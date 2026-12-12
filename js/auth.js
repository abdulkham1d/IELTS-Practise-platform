// Zero-dependency Supabase Auth + Cloud Sync client.
// Reads public config from GET /api/config (Vercel env vars: SUPABASE_URL, SUPABASE_ANON_KEY).
// When not configured or in Guest mode, the app continues working 100% locally in IndexedDB.

const SESSION_KEY = 'rr-auth-session';
const PKCE_VERIFIER_KEY = 'rr-pkce-verifier';
const SYNC_USER_STORES = new Set(['attempts', 'vocab', 'marks', 'mistakes']);

let runtimeConfig = { supabaseUrl: '', supabaseAnonKey: '', serverProviders: [] };
let configStatus = { loaded: false, cloudEnabled: false, offline: false };
let session = null;

const listeners = new Set();
const syncListeners = new Set();

let refreshPromise = null;
let authSettingsCache = null; // { url: string, data: object }
let authSettingsPromise = null;
let syncInFlight = null;
let lastCallbackParams = '';
let lastCallbackResult = null;

let syncStatus = {
  state: 'idle',
  lastSyncedAt: null,
  message: '',
  lastCount: 0,
};

function notify() {
  for (const fn of listeners) {
    try { fn(getUser()); } catch {}
  }
}

function notifySync() {
  const snapshot = getSyncStatus();
  for (const fn of syncListeners) {
    try { fn(snapshot); } catch {}
  }
}

function setSyncStatus(patch) {
  syncStatus = { ...syncStatus, ...patch };
  notifySync();
}

export function onAuthChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function onSyncChange(fn) {
  syncListeners.add(fn);
  return () => syncListeners.delete(fn);
}

export function getSyncStatus() {
  return { ...syncStatus };
}

export function getRuntimeConfig() {
  return runtimeConfig;
}

export function getConfigStatus() {
  return { ...configStatus };
}

export function isCloudEnabled() {
  return Boolean(runtimeConfig.supabaseUrl && runtimeConfig.supabaseAnonKey);
}

export function getSession() {
  return session;
}

export function getUser() {
  return session?.user || null;
}

export function getDisplayName() {
  const u = getUser();
  if (!u) return '';
  return u.user_metadata?.display_name || u.email?.split('@')[0] || 'Account';
}

function normalizeUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

function parseJwtExp(token) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length < 2) return 0;
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const payload = JSON.parse(atob(padded));
    return Number(payload?.exp) || 0;
  } catch {
    return 0;
  }
}

function normalizeSession(s) {
  if (!s || !s.access_token) return null;
  const out = { ...s };
  if (!out.expires_at && out.expires_in) {
    out.expires_at = Math.floor(Date.now() / 1000) + Number(out.expires_in);
  } else if (!out.expires_at) {
    const jwtExp = parseJwtExp(out.access_token);
    if (jwtExp) out.expires_at = jwtExp;
  }
  return out;
}

function saveSession(s) {
  session = normalizeSession(s);
  try {
    if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else localStorage.removeItem(SESSION_KEY);
  } catch { /* storage restricted */ }
  notify();
}

function headers(withAuth = true, overrideToken = '') {
  const h = {
    'Content-Type': 'application/json',
    apikey: runtimeConfig.supabaseAnonKey,
  };
  if (overrideToken) {
    h.Authorization = `Bearer ${overrideToken}`;
  } else if (withAuth && session?.access_token) {
    h.Authorization = `Bearer ${session.access_token}`;
  } else {
    h.Authorization = `Bearer ${runtimeConfig.supabaseAnonKey}`;
  }
  return h;
}

function extractError(data, fallback) {
  return (
    data?.error_description ||
    data?.msg ||
    data?.message ||
    data?.error ||
    fallback
  );
}

export async function initAuth() {
  try {
    const res = await fetch('/api/config');
    if (res.ok) {
      const cfg = await res.json();
      const nextUrl = normalizeUrl(cfg?.supabaseUrl);
      if (authSettingsCache && authSettingsCache.url !== nextUrl) {
        authSettingsCache = null;
      }
      runtimeConfig = {
        supabaseUrl: nextUrl,
        supabaseAnonKey: String(cfg?.supabaseAnonKey || '').trim(),
        serverProviders: Array.isArray(cfg?.serverProviders) ? cfg.serverProviders : [],
      };
      configStatus = {
        loaded: true,
        cloudEnabled: isCloudEnabled(),
        offline: false,
      };
    } else {
      runtimeConfig = { supabaseUrl: '', supabaseAnonKey: '', serverProviders: [] };
      configStatus = {
        loaded: true,
        cloudEnabled: false,
        offline: res.status >= 500,
        error: `Server configuration error (${res.status}).`,
      };
    }
  } catch {
    runtimeConfig = { supabaseUrl: '', supabaseAnonKey: '', serverProviders: [] };
    configStatus = {
      loaded: true,
      cloudEnabled: false,
      offline: true,
      error: 'Unable to reach /api/config.',
    };
  }

  if (!isCloudEnabled()) {
    session = null;
    notify();
    return;
  }

  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (raw) {
      const parsed = normalizeSession(JSON.parse(raw));
      if (parsed?.access_token) {
        session = parsed;
        // Refresh if within 5 minutes of expiry
        const expMs = (parsed.expires_at || parseJwtExp(parsed.access_token) || 0) * 1000;
        if (expMs && Date.now() > expMs - 300000) {
          if (parsed.refresh_token) {
            await refreshSession();
          } else if (Date.now() >= expMs) {
            saveSession(null);
            return;
          }
        }
      }
    }
  } catch {
    session = null;
  }
  notify();
}

export async function refreshSession() {
  if (!isCloudEnabled() || !session?.refresh_token) return false;
  if (refreshPromise) return refreshPromise;

  refreshPromise = (async () => {
    try {
      const res = await fetch(`${runtimeConfig.supabaseUrl}/auth/v1/token?grant_type=refresh_token`, {
        method: 'POST',
        headers: headers(false),
        body: JSON.stringify({ refresh_token: session.refresh_token }),
      });
      if (!res.ok) {
        saveSession(null);
        return false;
      }
      const data = await res.json().catch(() => null);
      if (!data?.access_token) {
        saveSession(null);
        return false;
      }
      saveSession({
        ...data,
        user: data.user || session?.user || null,
      });
      return true;
    } catch {
      // Preserve session on transient offline network failure
      return false;
    } finally {
      refreshPromise = null;
    }
  })();

  return refreshPromise;
}

export async function ensureValidSession() {
  if (!isCloudEnabled() || !session?.access_token) return false;
  const expSec = Number(session.expires_at) || parseJwtExp(session.access_token) || 0;
  if (expSec && Date.now() >= (expSec * 1000) - 60000) {
    if (session.refresh_token) return await refreshSession();
    saveSession(null);
    return false;
  }
  return true;
}

async function authedFetch(url, options = {}) {
  const valid = await ensureValidSession();
  if (!valid) {
    return new Response(JSON.stringify({ message: 'Session expired. Please sign in again.' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const buildOpts = () => ({
    ...options,
    headers: {
      ...headers(true),
      ...(options.headers || {}),
    },
  });

  let res = await fetch(url, buildOpts());
  if (res.status === 401) {
    if (session?.refresh_token) {
      const refreshed = await refreshSession();
      if (refreshed) {
        res = await fetch(url, buildOpts());
        if (res.status === 401) {
          saveSession(null);
        }
      }
      // Note: if !refreshed due to HTTP 400/401, refreshSession() already cleared session.
      // If !refreshed due to a transient offline network error, refreshSession() intentionally preserved session.
    } else {
      saveSession(null);
    }
  }
  return res;
}

export async function getAuthSettings() {
  if (!isCloudEnabled()) {
    return { external: { email: false, google: false, github: false } };
  }
  const currentUrl = runtimeConfig.supabaseUrl;
  if (authSettingsCache && authSettingsCache.url === currentUrl) {
    return authSettingsCache.data;
  }
  if (authSettingsPromise) return authSettingsPromise;

  authSettingsPromise = (async () => {
    try {
      const res = await fetch(`${currentUrl}/auth/v1/settings`, {
        headers: { apikey: runtimeConfig.supabaseAnonKey },
      });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (data && typeof data === 'object') {
          const normalized = {
            ...data,
            external: {
              email: true,
              google: false,
              github: false,
              ...(data.external || {}),
            },
          };
          authSettingsCache = { url: currentUrl, data: normalized };
          return normalized;
        }
      }
    } catch { /* fallback below */ }
    return { external: { email: true, google: false, github: false } };
  })().finally(() => {
    authSettingsPromise = null;
  });

  return authSettingsPromise;
}

export async function signUp({ email, password, displayName }) {
  if (!isCloudEnabled()) throw new Error('Cloud accounts are not configured on this server yet.');
  const cleanEmail = String(email || '').trim();
  const cleanName = (String(displayName || '').trim() || cleanEmail.split('@')[0] || 'Learner');
  const res = await fetch(`${runtimeConfig.supabaseUrl}/auth/v1/signup`, {
    method: 'POST',
    headers: headers(false),
    body: JSON.stringify({
      email: cleanEmail,
      password,
      data: { display_name: cleanName },
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(extractError(data, 'Sign up failed'));
  if (data.access_token) {
    saveSession(data);
    return { signedIn: true, user: getUser() };
  }
  return { signedIn: false, needsConfirm: true };
}

export async function signIn({ email, password }) {
  if (!isCloudEnabled()) throw new Error('Cloud accounts are not configured on this server yet.');
  const cleanEmail = String(email || '').trim();
  const res = await fetch(`${runtimeConfig.supabaseUrl}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: headers(false),
    body: JSON.stringify({ email: cleanEmail, password }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(extractError(data, 'Invalid email or password'));
  saveSession(data);
  return getUser();
}

export async function signOut() {
  if (isCloudEnabled() && session?.access_token) {
    fetch(`${runtimeConfig.supabaseUrl}/auth/v1/logout`, {
      method: 'POST',
      headers: headers(true),
    }).catch(() => {});
  }
  saveSession(null);
  setSyncStatus({
    state: 'idle',
    lastSyncedAt: null,
    message: 'Signed out (Guest mode)',
    lastCount: 0,
  });
}

export async function resetPasswordForEmail(email, redirectTo = '/auth/reset') {
  if (!isCloudEnabled()) throw new Error('Cloud accounts are not configured on this server yet.');
  const cleanEmail = String(email || '').trim();
  if (!cleanEmail) throw new Error('Please enter your email address.');
  const dest = new URL(redirectTo || '/auth/reset', window.location.origin).toString();
  const res = await fetch(
    `${runtimeConfig.supabaseUrl}/auth/v1/recover?redirect_to=${encodeURIComponent(dest)}`,
    {
      method: 'POST',
      headers: headers(false),
      body: JSON.stringify({ email: cleanEmail, redirect_to: dest }),
    },
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(extractError(data, 'Could not send password reset email.'));
  return {
    ok: true,
    message: 'If an account matches that email, a password reset link has been sent.',
  };
}

export async function updateProfile({ displayName }) {
  const cleanName = String(displayName || '').trim();
  if (!cleanName) throw new Error('Display name cannot be empty.');
  if (!isCloudEnabled()) throw new Error('Cloud accounts are not configured on this server yet.');
  if (!(await ensureValidSession())) {
    throw new Error('Please sign in again to update your profile.');
  }

  const res = await authedFetch(`${runtimeConfig.supabaseUrl}/auth/v1/user`, {
    method: 'PUT',
    body: JSON.stringify({ data: { display_name: cleanName } }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(extractError(data, 'Could not update profile.'));

  const baseUser = data?.user || (data?.id ? data : session?.user || {});
  const updatedUser = {
    ...baseUser,
    user_metadata: {
      ...(baseUser.user_metadata || {}),
      display_name: cleanName,
    },
  };
  saveSession({ ...session, user: updatedUser });

  // Keep public.profiles synchronized (best-effort so minimal mocks without /rest/v1/profiles still succeed)
  if (updatedUser.id) {
    try {
      await authedFetch(
        `${runtimeConfig.supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(updatedUser.id)}`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({ display_name: cleanName }),
        },
      );
    } catch { /* best-effort profile sync */ }
  }

  return updatedUser;
}

export async function updatePassword(newPassword) {
  if (typeof newPassword !== 'string' || newPassword.length < 8) {
    throw new Error('Password must be at least 8 characters.');
  }
  if (!isCloudEnabled()) throw new Error('Cloud accounts are not configured on this server yet.');
  if (!(await ensureValidSession())) {
    throw new Error('Your session has expired. Please sign in or request a new reset link.');
  }

  const res = await authedFetch(`${runtimeConfig.supabaseUrl}/auth/v1/user`, {
    method: 'PUT',
    body: JSON.stringify({ password: newPassword }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(extractError(data, 'Could not update password.'));

  const updatedUser = data?.user || (data?.id ? data : session?.user || null);
  if (session && updatedUser) {
    saveSession({ ...session, user: updatedUser });
  }
  return updatedUser;
}

export async function signInWithOAuth(provider, redirectTo = '/auth/callback', options = {}) {
  if (!isCloudEnabled()) throw new Error('Cloud accounts are not configured on this server yet.');
  const prov = String(provider || '').trim().toLowerCase();
  if (!prov) throw new Error('Missing OAuth provider.');

  const settings = await getAuthSettings();
  if (settings?.external?.[prov] !== true) {
    const label = prov === 'google' ? 'Google' : prov === 'github' ? 'GitHub' : prov[0].toUpperCase() + prov.slice(1);
    throw new Error(
      `${label} sign-in is not enabled in this Supabase project yet. Enable ${label} under Supabase Authentication → Providers, or sign in with email and password.`,
    );
  }

  const dest = new URL(redirectTo || '/auth/callback', window.location.origin).toString();
  const authUrl = new URL(`${runtimeConfig.supabaseUrl}/auth/v1/authorize`);
  authUrl.searchParams.set('provider', prov);
  authUrl.searchParams.set('redirect_to', dest);
  if (options?.scopes) authUrl.searchParams.set('scopes', String(options.scopes));

  const url = authUrl.toString();
  if (options?.redirect !== false) {
    window.location.assign(url);
  }
  return { url };
}

function stripAuthParams() {
  const url = new URL(window.location.href);
  const authKeys = [
    'access_token',
    'refresh_token',
    'expires_in',
    'expires_at',
    'token_type',
    'provider_token',
    'provider_refresh_token',
    'type',
    'code',
    'error',
    'error_code',
    'error_description',
  ];
  for (const k of authKeys) url.searchParams.delete(k);

  const rawHash = url.hash.replace(/^#/, '');
  if (rawHash) {
    const hp = new URLSearchParams(rawHash);
    if (authKeys.some((k) => hp.has(k))) {
      url.hash = '';
    }
  }
  window.history.replaceState(null, document.title, url.pathname + url.search + url.hash);
}

async function fetchUserByToken(accessToken) {
  const res = await fetch(`${runtimeConfig.supabaseUrl}/auth/v1/user`, {
    headers: headers(false, accessToken),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(extractError(data, 'Could not verify authentication session.'));
  }
  return data?.user || data;
}

export async function handleAuthCallback() {
  const rawHash = window.location.hash.replace(/^#/, '');
  const rawSearch = window.location.search.replace(/^\?/, '');
  const currentKey = `${rawSearch}#${rawHash}`;

  const hashParams = new URLSearchParams(rawHash);
  const searchParams = new URLSearchParams(rawSearch);

  const hasCallbackParams =
    hashParams.has('access_token') ||
    hashParams.has('error') ||
    hashParams.has('error_description') ||
    searchParams.has('code') ||
    searchParams.has('error') ||
    searchParams.has('error_description');

  if (!hasCallbackParams) {
    if (lastCallbackResult && lastCallbackParams) {
      return lastCallbackResult;
    }
    return { type: null, session: null, error: null };
  }

  lastCallbackParams = currentKey;

  // 1) Error callback (hash or query)
  const errDesc = hashParams.get('error_description') || searchParams.get('error_description');
  const errCode = hashParams.get('error') || searchParams.get('error');
  if (errDesc || errCode) {
    stripAuthParams();
    lastCallbackResult = {
      type: 'error',
      session: null,
      error: errDesc || errCode || 'Authentication failed.',
    };
    return lastCallbackResult;
  }

  // 2) Implicit / recovery hash tokens (#access_token=...&type=recovery)
  if (hashParams.has('access_token')) {
    const accessToken = hashParams.get('access_token') || '';
    const refreshToken = hashParams.get('refresh_token') || '';
    const expiresIn = Number(hashParams.get('expires_in')) || 3600;
    const expiresAt = Number(hashParams.get('expires_at')) || (Math.floor(Date.now() / 1000) + expiresIn);
    const tokenType = hashParams.get('token_type') || 'bearer';
    const type = hashParams.get('type') || 'oauth';

    stripAuthParams();

    if (!isCloudEnabled()) {
      lastCallbackResult = {
        type: 'error',
        session: null,
        error: 'Cloud accounts are not configured on this server yet.',
      };
      return lastCallbackResult;
    }

    try {
      const user = await fetchUserByToken(accessToken);
      saveSession({
        access_token: accessToken,
        refresh_token: refreshToken,
        expires_in: expiresIn,
        expires_at: expiresAt,
        token_type: tokenType,
        user,
      });
      lastCallbackResult = { type, session: getSession(), error: null };
      return lastCallbackResult;
    } catch (err) {
      saveSession(null);
      lastCallbackResult = {
        type: 'error',
        session: null,
        error: err.message || 'Could not complete sign-in.',
      };
      return lastCallbackResult;
    }
  }

  // 3) PKCE code exchange (?code=...)
  if (searchParams.has('code')) {
    const code = searchParams.get('code');
    const type = searchParams.get('type') || 'pkce';
    let verifier = '';
    try {
      verifier = sessionStorage.getItem(PKCE_VERIFIER_KEY) || '';
      sessionStorage.removeItem(PKCE_VERIFIER_KEY);
    } catch { /* storage restricted */ }

    stripAuthParams();

    if (!verifier) {
      lastCallbackResult = {
        type: 'error',
        session: null,
        error: 'Missing PKCE verification state. Please restart sign-in from this browser.',
      };
      return lastCallbackResult;
    }
    if (!isCloudEnabled()) {
      lastCallbackResult = {
        type: 'error',
        session: null,
        error: 'Cloud accounts are not configured on this server yet.',
      };
      return lastCallbackResult;
    }

    try {
      const res = await fetch(`${runtimeConfig.supabaseUrl}/auth/v1/token?grant_type=pkce`, {
        method: 'POST',
        headers: headers(false),
        body: JSON.stringify({ auth_code: code, code_verifier: verifier }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.access_token) {
        throw new Error(extractError(data, 'PKCE sign-in failed.'));
      }
      const user = data.user || (await fetchUserByToken(data.access_token));
      saveSession({ ...data, user });
      lastCallbackResult = { type, session: getSession(), error: null };
      return lastCallbackResult;
    } catch (err) {
      saveSession(null);
      lastCallbackResult = {
        type: 'error',
        session: null,
        error: err.message || 'Could not complete PKCE sign-in.',
      };
      return lastCallbackResult;
    }
  }

  return { type: null, session: null, error: null };
}

// ---- Cloud Sync (PostgREST) ---------------------------------------------

export async function cloudUpsert(store, item, options = {}) {
  if (!isCloudEnabled() || !session?.user?.id) return { ok: false, skipped: true };
  if (store !== 'tests' && !SYNC_USER_STORES.has(store)) return { ok: false, skipped: true };
  const base = `${runtimeConfig.supabaseUrl}/rest/v1`;
  const suppressStatuses = options.suppressErrorStatus || [];
  const skipStatusUpdate = Boolean(options.skipStatusUpdate);

  if (store === 'tests') {
    if (!item?.id || (item.ownerId && item.ownerId !== session.user.id)) {
      return { ok: false, skipped: true };
    }
    const payload = {
      id: item.id,
      owner_id: session.user.id,
      owner_name: item.ownerName || getDisplayName(),
      is_public: Boolean(item.isPublic),
      title: item.title || 'Untitled Test',
      data: { ...item, ownerId: session.user.id, ownerName: item.ownerName || getDisplayName() },
    };
    try {
      const res = await authedFetch(`${base}/tests`, {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates' },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        if (!skipStatusUpdate) {
          setSyncStatus({ state: 'synced', lastSyncedAt: Date.now(), message: 'Synced to cloud' });
        }
        return { ok: true };
      }
      if (!skipStatusUpdate && !suppressStatuses.includes(res.status)) {
        setSyncStatus({ state: 'error', message: `Cloud sync failed (${res.status})` });
      }
      return { ok: false, status: res.status };
    } catch {
      if (!skipStatusUpdate) {
        setSyncStatus({ state: 'offline', message: 'Offline — saved locally' });
      }
      return { ok: false, offline: true };
    }
  }

  const itemId = item?.id || item?.key;
  if (!itemId) return { ok: false, skipped: true };
  try {
    const res = await authedFetch(`${base}/user_items`, {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify({
        user_id: session.user.id,
        store,
        item_id: String(itemId),
        data: item,
        updated_at: new Date().toISOString(),
      }),
    });
    if (res.ok) {
      if (!skipStatusUpdate) {
        setSyncStatus({ state: 'synced', lastSyncedAt: Date.now(), message: 'Synced to cloud' });
      }
      return { ok: true };
    }
    if (!skipStatusUpdate && !suppressStatuses.includes(res.status)) {
      setSyncStatus({ state: 'error', message: `Cloud sync failed (${res.status})` });
    }
    return { ok: false, status: res.status };
  } catch {
    if (!skipStatusUpdate) {
      setSyncStatus({ state: 'offline', message: 'Offline — saved locally' });
    }
    return { ok: false, offline: true };
  }
}

export async function cloudDelete(store, id) {
  if (!isCloudEnabled() || !session?.user?.id || !id) return { ok: false, skipped: true };
  if (store !== 'tests' && !SYNC_USER_STORES.has(store)) return { ok: false, skipped: true };
  const base = `${runtimeConfig.supabaseUrl}/rest/v1`;

  try {
    let res;
    if (store === 'tests') {
      res = await authedFetch(
        `${base}/tests?id=eq.${encodeURIComponent(id)}&owner_id=eq.${encodeURIComponent(session.user.id)}`,
        { method: 'DELETE' },
      );
    } else {
      res = await authedFetch(
        `${base}/user_items?user_id=eq.${encodeURIComponent(session.user.id)}&store=eq.${store}&item_id=eq.${encodeURIComponent(id)}`,
        { method: 'DELETE' },
      );
    }
    if (res.ok) {
      setSyncStatus({ state: 'synced', lastSyncedAt: Date.now(), message: 'Synced to cloud' });
      return { ok: true };
    }
    setSyncStatus({ state: 'error', message: `Cloud delete failed (${res.status})` });
    return { ok: false, status: res.status };
  } catch {
    setSyncStatus({ state: 'offline', message: 'Offline — deleted locally' });
    return { ok: false, offline: true };
  }
}

async function pullInternal(localPut) {
  if (!isCloudEnabled()) return { pulled: 0, offline: false, error: false };
  const base = `${runtimeConfig.supabaseUrl}/rest/v1`;
  let pulled = 0;
  let offline = false;
  let error = false;

  // 1) Tests: public library (even for guests!) + user's private tests if signed in
  try {
    const url = `${base}/tests?select=id,owner_id,owner_name,is_public,data&order=created_at.desc&limit=200`;
    const res = session?.access_token
      ? await authedFetch(url)
      : await fetch(url, { headers: headers(false) });
    if (res.ok) {
      const rows = await res.json();
      for (const r of rows || []) {
        if (!r.data) continue;
        await localPut('tests', {
          ...r.data,
          id: r.id,
          ownerId: r.owner_id,
          ownerName: r.owner_name,
          isPublic: r.is_public,
        });
        pulled++;
      }
    } else {
      error = true;
    }
  } catch {
    offline = true;
  }

  // 2) Private per-user items (only when signed in)
  if (session?.user?.id) {
    try {
      const res = await authedFetch(
        `${base}/user_items?user_id=eq.${encodeURIComponent(session.user.id)}&select=store,data`,
      );
      if (res.ok) {
        const rows = await res.json();
        for (const r of rows || []) {
          if (r.store && r.data) {
            await localPut(r.store, r.data);
            pulled++;
          }
        }
      } else {
        error = true;
      }
    } catch {
      offline = true;
    }
  }

  return { pulled, offline, error };
}

// Pull all public tests + user's private items from Supabase into local IndexedDB
export async function cloudPullAll(localPut) {
  const res = await pullInternal(localPut);
  return { pulled: res.pulled };
}

async function pushInternal(localGetAll) {
  if (!isCloudEnabled() || !session?.user?.id || typeof localGetAll !== 'function') {
    return { pushed: 0, offline: false, error: false };
  }
  if (!(await ensureValidSession())) {
    return { pushed: 0, offline: false, error: true };
  }

  let pushed = 0;
  let offline = false;
  let error = false;

  // 1) Push local unowned or self-owned tests (tolerate per-item 403/409 collisions such as sample_vertical_forests)
  try {
    const tests = (await localGetAll('tests')) || [];
    for (const item of tests) {
      if (!item?.id) continue;
      if (item.ownerId && item.ownerId !== session.user.id) continue;
      const res = await cloudUpsert('tests', item, {
        suppressErrorStatus: [403, 409],
        skipStatusUpdate: true,
      });
      if (res.ok) pushed++;
      else if (res.offline) offline = true;
      else if (!res.skipped && res.status !== 403 && res.status !== 409) error = true;
    }
  } catch {
    offline = true;
  }

  // 2) Push user-scoped stores
  for (const store of SYNC_USER_STORES) {
    try {
      const items = (await localGetAll(store)) || [];
      for (const item of items) {
        if (!(item?.id || item?.key)) continue;
        const res = await cloudUpsert(store, item, { skipStatusUpdate: true });
        if (res.ok) pushed++;
        else if (res.offline) offline = true;
        else if (!res.skipped) error = true;
      }
    } catch {
      offline = true;
    }
  }

  return { pushed, offline, error };
}

export async function cloudPushLocalGuestData(localGetAll) {
  const res = await pushInternal(localGetAll);
  return { pushed: res.pushed };
}

export async function syncNow(dbApi) {
  if (syncInFlight) return syncInFlight;

  syncInFlight = (async () => {
    if (!isCloudEnabled()) {
      setSyncStatus({
        state: configStatus.offline ? 'offline' : 'idle',
        message: configStatus.offline
          ? 'Cloud configuration unreachable — working locally.'
          : 'Guest mode (local IndexedDB only).',
        lastCount: 0,
      });
      return { pushed: 0, pulled: 0 };
    }

    setSyncStatus({ state: 'syncing', message: 'Syncing with cloud...' });

    const localGetAll = dbApi?.all || dbApi?.getAll;
    const localPut = dbApi?.putLocal;

    let pushed = 0;
    let pulled = 0;
    let sawOffline = false;
    let sawError = false;

    if (session?.user?.id && typeof localGetAll === 'function') {
      const pushRes = await pushInternal(localGetAll);
      pushed = pushRes.pushed;
      if (pushRes.offline) sawOffline = true;
      if (pushRes.error) sawError = true;
    }

    if (typeof localPut === 'function') {
      const pullRes = await pullInternal(localPut);
      pulled = pullRes.pulled;
      if (pullRes.offline) sawOffline = true;
      if (pullRes.error) sawError = true;
    }

    if (sawOffline) {
      setSyncStatus({
        state: 'offline',
        message: 'Offline — changes remain saved locally.',
        lastCount: pushed + pulled,
      });
    } else if (sawError) {
      setSyncStatus({
        state: 'error',
        message: 'Some items could not sync with the server.',
        lastCount: pushed + pulled,
      });
    } else {
      setSyncStatus({
        state: 'synced',
        lastSyncedAt: Date.now(),
        lastCount: pushed + pulled,
        message: session?.user?.id
          ? `Synced (${pushed} pushed, ${pulled} pulled)`
          : `Public library updated (${pulled} items)`,
      });
    }

    return { pushed, pulled };
  })().finally(() => {
    syncInFlight = null;
  });

  return syncInFlight;
}
