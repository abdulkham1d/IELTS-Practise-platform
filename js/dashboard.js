// Reading Room — /dashboard Hub Controller
import {
  initAuth,
  handleAuthCallback,
  isCloudEnabled,
  getConfigStatus,
  getUser,
  getDisplayName,
  onAuthChange,
  getSyncStatus,
  onSyncChange,
  cloudPullAll,
  syncNow,
} from '/js/auth.js';
import { openAuthModal, openAccountModal } from '/js/auth-ui.js';
import { db, setSetting } from '/js/db.js';
import { getDueCards } from '/js/vocab.js';
import { fmtBand } from '/js/band.js';
import { toast } from '/js/util.js';

function $(id) {
  return document.getElementById(id);
}

function syncThemeUI() {
  const isDark = document.documentElement.dataset.theme === 'dark';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', isDark ? '#181715' : '#F7F4EE');

  const btn = $('theme-toggle');
  if (btn) {
    btn.setAttribute('aria-pressed', isDark ? 'true' : 'false');
    btn.textContent = isDark ? 'Light mode' : 'Dark mode';
    btn.setAttribute('aria-label', isDark ? 'Switch to light theme' : 'Switch to dark theme');
  }
}

function initThemeToggle() {
  syncThemeUI();
  const btn = $('theme-toggle');
  if (!btn) return;
  btn.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    if (next === 'dark') document.documentElement.dataset.theme = 'dark';
    else delete document.documentElement.dataset.theme;
    try {
      localStorage.setItem('rr-theme', next);
    } catch { /* ignore storage restrictions */ }
    syncThemeUI();
    setSetting('appTheme', next).catch(() => {});
  });
}

function showBanner(kind, message, actionHref = '', actionLabel = '') {
  const banner = $('dash-banner');
  if (!banner) return;
  banner.className = `auth-banner auth-banner--${kind}`;
  banner.setAttribute('role', kind === 'err' ? 'alert' : 'status');
  banner.innerHTML = '';

  const text = document.createElement('p');
  text.className = 'auth-banner__text';
  text.textContent = message;
  banner.append(text);

  if (actionHref && actionLabel) {
    const actions = document.createElement('div');
    actions.className = 'dash-banner__actions';
    const link = document.createElement('a');
    link.className = 'auth-banner-action';
    link.href = actionHref;
    link.textContent = actionLabel;
    actions.append(link);
    banner.append(actions);
  }

  banner.hidden = false;
}

function peekLocalUser() {
  try {
    const raw = localStorage.getItem('rr-auth-session');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed?.user || null;
  } catch {
    return null;
  }
}

function getEffectiveUser() {
  return getUser() || (!getConfigStatus().loaded ? peekLocalUser() : null);
}

function getEffectiveDisplayName(user) {
  if (!user) return '';
  if (getUser()) return getDisplayName();
  return user.user_metadata?.display_name || user.email?.split('@')[0] || 'Account';
}

function renderSyncPill(status = getSyncStatus()) {
  const pill = $('sync-pill');
  if (!pill) return;

  const cfg = getConfigStatus();
  const user = getEffectiveUser();
  let cls = 'auth-sync-badge auth-sync-badge--idle';
  let label = 'Guest · Local';

  if (cfg.offline) {
    cls = 'auth-sync-badge auth-sync-badge--offline';
    label = 'Offline · Local';
  } else if (cfg.loaded && !isCloudEnabled()) {
    cls = 'auth-sync-badge auth-sync-badge--idle';
    label = 'Guest · Local';
  } else if (user) {
    if (status.state === 'syncing') {
      cls = 'auth-sync-badge auth-sync-badge--syncing';
      label = 'Syncing...';
    } else if (status.state === 'synced') {
      cls = 'auth-sync-badge auth-sync-badge--synced';
      label = 'Cloud synced';
    } else if (status.state === 'offline') {
      cls = 'auth-sync-badge auth-sync-badge--offline';
      label = 'Offline · Local';
    } else if (status.state === 'error') {
      cls = 'auth-sync-badge auth-sync-badge--error';
      label = 'Sync error';
    } else {
      cls = 'auth-sync-badge auth-sync-badge--synced';
      label = 'Cloud ready';
    }
  } else if (status.state === 'syncing') {
    cls = 'auth-sync-badge auth-sync-badge--syncing';
    label = 'Syncing...';
  }

  pill.className = cls;
  pill.textContent = label;
  if (status.message) pill.title = status.message;
  else pill.removeAttribute('title');
}

function renderAuthUI() {
  const user = getEffectiveUser();
  const displayName = getEffectiveDisplayName(user);
  const authBtn = $('auth-btn');
  const navAuthLink = $('nav-auth-link');
  const eyebrow = $('hero-eyebrow');
  const lead = $('hero-lead');
  const subActions = $('hero-auth-actions');

  if (authBtn) {
    if (user) {
      authBtn.textContent = displayName;
      authBtn.className = 'btn btn--secondary dash-auth-btn is-signed-in';
      authBtn.setAttribute('aria-label', 'Open account settings');
      authBtn.onclick = () =>
        openAccountModal({
          onSignOut: () => {
            renderAuthUI();
            renderSyncPill(getSyncStatus());
            renderStats();
          },
          onSyncComplete: () => renderStats(),
        });
    } else {
      authBtn.textContent = 'Sign in';
      authBtn.className = 'btn btn--secondary dash-auth-btn';
      authBtn.setAttribute('aria-label', 'Sign in or create an account');
      authBtn.onclick = () =>
        openAuthModal({
          mode: 'signin',
          redirectTo: '/dashboard',
          onAuthenticated: async () => {
            renderAuthUI();
            renderSyncPill(getSyncStatus());
            await renderStats();
          },
        });
    }
  }

  if (navAuthLink) {
    navAuthLink.textContent = user ? 'Account' : 'Sign in';
  }

  if (eyebrow) {
    eyebrow.textContent = user
      ? `Signed in as ${displayName}`
      : 'IELTS Prep Hub · Guest & Cloud Sync';
  }

  if (lead) {
    if (user) {
      lead.textContent =
        'Your Reading Lab attempts, saved vocabulary cards, and highlights stay synced between local IndexedDB and your cloud account.';
    } else if (getConfigStatus().offline) {
      lead.textContent =
        'Cloud configuration could not be reached right now. You are studying locally in Guest Mode with private IndexedDB storage.';
    } else {
      lead.textContent =
        'Launch the Reading Lab in Guest Mode with private IndexedDB storage, or sign in to sync attempts, vocabulary cards, and highlights across devices.';
    }
  }

  if (subActions) {
    subActions.innerHTML = '';
    if (user) {
      const syncBtn = document.createElement('button');
      syncBtn.type = 'button';
      syncBtn.id = 'hero-sync-btn';
      syncBtn.className = 'btn btn--secondary';
      syncBtn.textContent = 'Sync now';
      syncBtn.addEventListener('click', async () => {
        syncBtn.disabled = true;
        syncBtn.textContent = 'Syncing...';
        try {
          const res = await syncNow(db);
          await renderStats();
          toast(`Sync complete (${res.pushed} pushed, ${res.pulled} pulled)`, 'ok', 2400);
        } catch (err) {
          toast(err?.message || 'Sync failed — local data is safe', 'warn', 3200);
        } finally {
          syncBtn.disabled = false;
          syncBtn.textContent = 'Sync now';
        }
      });

      const acctLink = document.createElement('a');
      acctLink.className = 'btn btn--secondary';
      acctLink.href = '/auth';
      acctLink.textContent = 'Account settings';
      subActions.append(syncBtn, acctLink);
    } else {
      const signInLink = document.createElement('a');
      signInLink.className = 'btn btn--secondary';
      signInLink.href = '/auth?mode=signin';
      signInLink.textContent = 'Sign in / Sync';
      subActions.append(signInLink);
    }
  }
}

async function renderStats() {
  try {
    const [tests, attempts, vocab, mistakes] = await Promise.all([
      db.getAll('tests'),
      db.getAll('attempts'),
      db.getAll('vocab'),
      db.getAll('mistakes'),
    ]);

    const savedTests = tests.length;
    const finished = attempts
      .filter((a) => a.finishedAt && a.graded)
      .sort((a, b) => b.finishedAt - a.finishedAt);
    const completedAttempts = finished.length;
    const last5 = finished.slice(0, 5);
    const predictedBand = last5.length
      ? Math.round(
          (last5.reduce((sum, a) => sum + Number(a.graded?.band || 0), 0) / last5.length) * 2
        ) / 2
      : null;

    const dueVocab = getDueCards(vocab).length;
    const totalVocab = vocab.length;
    const activeMistakes = mistakes.filter((m) => !m.resolved).length;

    const bandEl = $('stat-band');
    const bandSubEl = $('stat-band-sub');
    const testsEl = $('stat-tests');
    const testsSubEl = $('stat-tests-sub');
    const attemptsEl = $('stat-attempts');
    const attemptsSubEl = $('stat-attempts-sub');
    const vocabEl = $('stat-vocab');
    const vocabSubEl = $('stat-vocab-sub');
    const mistakesEl = $('stat-mistakes');
    const mistakesSubEl = $('stat-mistakes-sub');
    const cardSummaryEl = $('reading-card-summary');

    if (bandEl) bandEl.textContent = predictedBand !== null ? fmtBand(predictedBand) : '—';
    if (bandSubEl) {
      bandSubEl.textContent = last5.length
        ? `Avg of last ${last5.length} test(s)`
        : 'Complete a test to predict';
    }
    if (testsEl) testsEl.textContent = String(savedTests);
    if (testsSubEl) testsSubEl.textContent = savedTests === 1 ? '1 test in library' : 'In local library';
    if (attemptsEl) attemptsEl.textContent = String(completedAttempts);
    if (attemptsSubEl) {
      attemptsSubEl.textContent = completedAttempts === 1 ? '1 graded session' : 'Graded sessions';
    }
    if (vocabEl) vocabEl.textContent = String(dueVocab);
    if (vocabSubEl) vocabSubEl.textContent = `${totalVocab} saved total`;
    if (mistakesEl) mistakesEl.textContent = String(activeMistakes);
    if (mistakesSubEl) {
      mistakesSubEl.textContent = activeMistakes === 1 ? '1 open in journal' : 'Open in journal';
    }

    if (cardSummaryEl) {
      if (savedTests > 0 || completedAttempts > 0) {
        const bandText = predictedBand !== null ? ` · Band ${fmtBand(predictedBand)}` : '';
        cardSummaryEl.textContent = `${savedTests} saved test(s) · ${completedAttempts} completed${bandText}`;
      } else {
        cardSummaryEl.textContent = getUser()
          ? 'Ready · Cloud account connected'
          : 'Ready in Guest Mode · Local IndexedDB';
      }
    }
  } catch {
    // Keep default fallback values cleanly if IndexedDB is temporarily unavailable
  }
}

async function bootDashboard() {
  initThemeToggle();
  renderAuthUI();
  renderSyncPill(getSyncStatus());

  const statsPromise = renderStats();
  await initAuth();
  const cb = await handleAuthCallback().catch((err) => ({
    type: null,
    session: null,
    error: err?.message || null,
  }));

  if (cb?.type === 'recovery' && cb?.session) {
    window.location.replace('/auth/reset');
    return;
  }

  if (cb?.error) {
    showBanner('err', cb.error, '/auth?mode=signin', 'Open Sign In');
  }

  onAuthChange(() => {
    renderAuthUI();
    renderSyncPill(getSyncStatus());
  });
  onSyncChange((status) => {
    renderSyncPill(status);
  });

  renderAuthUI();
  renderSyncPill(getSyncStatus());
  await statsPromise;

  if (isCloudEnabled()) {
    if (getUser()) {
      await syncNow(db).catch(() => {});
      await renderStats();
    } else {
      cloudPullAll(db.putLocal)
        .then(({ pulled }) => {
          if (pulled > 0) return renderStats();
          return null;
        })
        .catch(() => {});
    }
  }
}

document.addEventListener('DOMContentLoaded', bootDashboard);
