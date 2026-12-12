import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import net from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export const DEFAULT_ROOT = resolve(__dirname, '../..');
export const DEFAULT_CHROME_PATH =
  process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
export const DEFAULT_PLAYWRIGHT_CORE_PATH =
  process.env.PLAYWRIGHT_CORE_PATH ||
  'C:\\Users\\user\\.gemini\\antigravity\\scratch\\teamwork\\bd6196eb-a67b-4ce4-8663-31fbf96bf1c6\\e2e_runner\\node_modules\\playwright-core\\index.mjs';

export const QUIET_LUXURY = {
  bgHex: '#f7f4ee',
  bgRgb: 'rgb(247, 244, 238)',
  inkHex: '#20201e',
  inkRgb: 'rgb(32, 32, 30)',
  primaryHex: '#30312f',
  primaryRgb: 'rgb(48, 49, 47)',
  accentHex: '#b08d57',
  accentRgb: 'rgb(176, 141, 87)',
};

// ---- Structured Check Collector -------------------------------------------

export function createSuiteRunner(tier, suiteName) {
  const results = [];

  async function check(feature, name, fn) {
    const start = Date.now();
    try {
      await fn();
      results.push({ tier, suite: suiteName, feature, name, passed: true, durationMs: Date.now() - start });
    } catch (err) {
      results.push({
        tier,
        suite: suiteName,
        feature,
        name,
        passed: false,
        durationMs: Date.now() - start,
        error: err instanceof Error ? err.stack || err.message : String(err),
      });
    }
  }

  return { check, results };
}

// ---- TCP Port & Server Lifecycle ------------------------------------------

export async function findFreePort() {
  return new Promise((resolvePort, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolvePort(port)));
    });
  });
}

function killProcessTree(child) {
  if (!child || child.exitCode !== null) return;
  try {
    child.kill();
  } catch { /* ignore */ }

  if (process.platform === 'win32' && child.pid) {
    try {
      execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch { /* already exited */ }
  }
}

export async function startAppServer({ root = DEFAULT_ROOT, port, env = {} } = {}) {
  const externalBase = process.env.BASE_URL?.trim();
  if (externalBase) {
    const baseUrl = externalBase.replace(/\/+$/, '');
    return {
      baseUrl,
      external: true,
      getLogs: () => ({ stdout: '', stderr: '' }),
      stop: async () => {},
    };
  }

  let selectedPort = port ?? (process.env.TEST_PORT ? Number(process.env.TEST_PORT) : await findFreePort());
  if (!Number.isInteger(selectedPort) || selectedPort <= 0) {
    throw new Error(`Invalid TEST_PORT: ${selectedPort}. Must be a positive integer (never 0).`);
  }

  const child = spawn(process.execPath, ['server.mjs', '--no-open'], {
    cwd: root,
    env: { ...process.env, PORT: String(selectedPort), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: false,
    windowsHide: true,
  });

  let stdout = '';
  let stderr = '';
  child.stdout?.on('data', (d) => { stdout += d.toString(); });
  child.stderr?.on('data', (d) => { stderr += d.toString(); });

  let stopped = false;
  const onSignal = () => {
    killProcessTree(child);
    process.exit(130);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  const stop = async () => {
    if (stopped) return;
    stopped = true;
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    if (child.exitCode !== null) return;

    await new Promise((resolveStop) => {
      const timer = setTimeout(() => {
        killProcessTree(child);
        resolveStop();
      }, 3000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolveStop();
      });
      try {
        child.kill('SIGTERM');
      } catch {
        killProcessTree(child);
      }
    });
  };

  const baseUrl = `http://127.0.0.1:${selectedPort}`;
  const deadline = Date.now() + 10_000;
  let exitedEarly = null;
  child.once('exit', (code, signal) => {
    exitedEarly = `server.mjs exited early (code=${code}, signal=${signal}).\nstdout:\n${stdout}\nstderr:\n${stderr}`;
  });
  child.once('error', (err) => {
    exitedEarly = `server.mjs spawn error: ${err.message}`;
  });

  while (Date.now() < deadline) {
    if (exitedEarly) {
      await stop();
      throw new Error(exitedEarly);
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.status === 200) {
        const json = await res.json();
        if (json?.ok === true) {
          return {
            baseUrl,
            port: selectedPort,
            external: false,
            getLogs: () => ({ stdout, stderr }),
            stop,
          };
        }
      }
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 50));
  }

  await stop();
  throw new Error(`Timed out waiting for ${baseUrl}/api/health.\nstdout:\n${stdout}\nstderr:\n${stderr}`);
}

// ---- Playwright & Browser Factory -----------------------------------------

export async function loadPlaywright() {
  const candidates = [
    DEFAULT_PLAYWRIGHT_CORE_PATH,
    join(DEFAULT_ROOT, '..', 'e2e_runner', 'node_modules', 'playwright-core', 'index.mjs'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return import(pathToFileURL(candidate).href);
    }
  }
  try {
    return await import('playwright-core');
  } catch {
    throw new Error(
      `Could not locate playwright-core. Looked at ${DEFAULT_PLAYWRIGHT_CORE_PATH}. ` +
      `Set PLAYWRIGHT_CORE_PATH or install playwright-core in the external e2e_runner scratch directory.`
    );
  }
}

export async function launchBrowser() {
  const pw = await loadPlaywright();
  const executablePath = DEFAULT_CHROME_PATH;
  if (!existsSync(executablePath)) {
    throw new Error(`Chrome executable not found at ${executablePath}. Set CHROME_PATH if installed elsewhere.`);
  }
  return pw.chromium.launch({
    executablePath,
    headless: true,
    args: [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--disable-background-timer-throttling',
      '--mute-audio',
    ],
  });
}

export async function createIsolatedContext(browser, { viewport = { width: 1440, height: 900 }, timeout = 2500 } = {}) {
  const ctx = await browser.newContext({ viewport });
  ctx.setDefaultTimeout(timeout);
  ctx.setDefaultNavigationTimeout(8000);
  return ctx;
}

export async function gotoOk(page, url, waitUntil = 'networkidle') {
  const res = await page.goto(url, { waitUntil });
  assert.ok(res, `No response navigating to ${url}`);
  assert.equal(res.status(), 200, `Expected HTTP 200 for ${url}, got ${res.status()}`);
  return res;
}

// ---- Console, PageError & Local Asset Collector ---------------------------

export function attachCollectors(page, baseUrl) {
  const consoleErrors = [];
  const pageErrors = [];
  const localFailedRequests = [];
  const localHttp5xx = [];
  const brokenLocalAssets = [];

  const isLocal = (url) => {
    try {
      const u = new URL(url);
      const base = new URL(baseUrl);
      return u.origin === base.origin;
    } catch {
      return false;
    }
  };

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.stack || err.message || String(err));
  });
  page.on('requestfailed', (req) => {
    const url = req.url();
    if (isLocal(url)) {
      localFailedRequests.push(`${req.method()} ${url}: ${req.failure()?.errorText || 'failed'}`);
    }
  });
  page.on('response', (res) => {
    const url = res.url();
    if (!isLocal(url)) return;
    const status = res.status();
    if (status >= 500) {
      localHttp5xx.push(`${status} ${url}`);
    }
    const rtype = res.request().resourceType();
    if (['stylesheet', 'script', 'image', 'font'].includes(rtype) && status >= 400) {
      brokenLocalAssets.push(`${status} [${rtype}] ${url}`);
    }
  });

  return {
    consoleErrors,
    pageErrors,
    localFailedRequests,
    localHttp5xx,
    brokenLocalAssets,
    reset() {
      consoleErrors.length = 0;
      pageErrors.length = 0;
      localFailedRequests.length = 0;
      localHttp5xx.length = 0;
      brokenLocalAssets.length = 0;
    },
    assertClean(
      label = 'page',
      {
        allowConsoleErrorPatterns = [],
        allowFailedRequestPatterns = [],
        allowHttp5xxPatterns = [],
      } = {}
    ) {
      const unexpectedConsole = consoleErrors.filter(
        (txt) => !allowConsoleErrorPatterns.some((re) => re.test(txt))
      );
      const unexpectedFailed = localFailedRequests.filter(
        (txt) => !allowFailedRequestPatterns.some((re) => re.test(txt))
      );
      const unexpected5xx = localHttp5xx.filter(
        (txt) => !allowHttp5xxPatterns.some((re) => re.test(txt))
      );
      assert.deepEqual(pageErrors, [], `${label}: uncaught page errors: ${pageErrors.join(' | ')}`);
      assert.deepEqual(unexpectedConsole, [], `${label}: console errors: ${unexpectedConsole.join(' | ')}`);
      assert.deepEqual(unexpectedFailed, [], `${label}: local request failures: ${unexpectedFailed.join(' | ')}`);
      assert.deepEqual(unexpected5xx, [], `${label}: local 5xx responses: ${unexpected5xx.join(' | ')}`);
      assert.deepEqual(brokenLocalAssets, [], `${label}: broken local assets: ${brokenLocalAssets.join(' | ')}`);
    },
  };
}

// ---- Stateful Supabase + /api/config Mock ---------------------------------

export async function installSupabaseMock(context, options = {}) {
  const supabaseUrl = (options.supabaseUrl || 'https://mock-supabase.local').replace(/\/+$/, '');
  const supabaseAnonKey = options.supabaseAnonKey || 'mock-anon-key-123';
  const cloudEnabled = options.cloudEnabled ?? true;
  const configOffline = options.configOffline ?? false;
  const configServerError = options.configServerError ?? false;
  const stubExternalFonts = options.stubExternalFonts ?? true;

  let seq = 1;
  const nextId = (prefix) => `${prefix}_${seq++}`;

  const state = {
    providers: { email: true, google: true, github: true, ...(options.providers || {}) },
    failRefresh: Boolean(options.failRefresh),
    simulateExpiredAccessOnce: Boolean(options.simulateExpiredAccessOnce),
    expiredTokenTriggered: false,
    refreshCount: 0,
    usersByEmail: new Map(),
    usersById: new Map(),
    profiles: new Map(),
    tests: [...(options.seedTests || [])],
    userItems: new Map(),
    tokens: new Map(), // accessToken -> userId
    refreshTokens: new Map(), // refreshToken -> userId
  };

  function makeUserRecord({ id, email, password, displayName }) {
    const uid = id || nextId('00000000-0000-4000-8000-00000000000');
    const user = {
      id: uid,
      email,
      password,
      user_metadata: { display_name: displayName || email.split('@')[0] },
      created_at: new Date().toISOString(),
    };
    state.usersByEmail.set(email.toLowerCase(), user);
    state.usersById.set(uid, user);
    state.profiles.set(uid, {
      id: uid,
      display_name: user.user_metadata.display_name,
      role: 'student',
      created_at: user.created_at,
    });
    return user;
  }

  for (const seed of options.seedUsers || []) {
    makeUserRecord(seed);
  }

  function publicUser(u) {
    return {
      id: u.id,
      email: u.email,
      user_metadata: { ...u.user_metadata },
      created_at: u.created_at,
    };
  }

  function issueSession(u) {
    const access_token = nextId('mock_access');
    const refresh_token = nextId('mock_refresh');
    state.tokens.set(access_token, u.id);
    state.refreshTokens.set(refresh_token, u.id);
    return {
      access_token,
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      refresh_token,
      user: publicUser(u),
    };
  }

  function parseBearer(reqHeaders) {
    const auth = reqHeaders.authorization || reqHeaders.Authorization || '';
    const m = /^Bearer\s+(.+)$/i.exec(auth);
    return m ? m[1] : '';
  }

  function authenticateRequest(reqHeaders) {
    const token = parseBearer(reqHeaders);
    if (!token || token === supabaseAnonKey) return { user: null, token, isExpired: false };
    if (token.startsWith('expired_')) {
      return { user: null, token, isExpired: true };
    }
    if (state.simulateExpiredAccessOnce && !state.expiredTokenTriggered) {
      state.expiredTokenTriggered = true;
      return { user: null, token, isExpired: true };
    }
    const uid = state.tokens.get(token);
    if (!uid) {
      // Also support deterministic pre-seeded test tokens like recovery_tok_1
      if (token.startsWith('recovery_') || token.startsWith('oauth_')) {
        const firstUser = [...state.usersById.values()][0] || makeUserRecord({ email: 'recovered@example.com', password: 'password123', displayName: 'Recovered User' });
        state.tokens.set(token, firstUser.id);
        return { user: firstUser, token, isExpired: false };
      }
      return { user: null, token, isExpired: true };
    }
    return { user: state.usersById.get(uid) || null, token, isExpired: false };
  }

  const calls = [];
  const recordCall = (method, pathname, search, body) => {
    calls.push({ method, pathname, search, body, ts: Date.now() });
  };

  if (stubExternalFonts) {
    await context.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) =>
      route.fulfill({ status: 200, contentType: 'text/css; charset=utf-8', body: '/* stubbed external font */' })
    );
  }

  await context.route('**/api/config', async (route) => {
    const req = route.request();
    recordCall(req.method(), '/api/config', '', null);
    if (configOffline) return route.abort('failed');
    if (configServerError) {
      return route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Config unavailable' }),
      });
    }
    if (!cloudEnabled) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ supabaseUrl: '', supabaseAnonKey: '', serverProviders: [] }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ supabaseUrl, supabaseAnonKey, serverProviders: [] }),
    });
  });

  await context.route(`${supabaseUrl}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const method = req.method().toUpperCase();
    const pathname = url.pathname;
    const rawBody = req.postData() || '';
    let body = null;
    try {
      body = rawBody ? JSON.parse(rawBody) : null;
    } catch {
      body = rawBody;
    }
    recordCall(method, pathname, url.search, body);

    const json = (status, data) =>
      route.fulfill({
        status,
        contentType: 'application/json',
        body: JSON.stringify(data),
      });

    // ---- GoTrue: /auth/v1/* ----
    if (pathname === '/auth/v1/settings' && method === 'GET') {
      return json(200, { external: state.providers });
    }

    if (pathname === '/auth/v1/signup' && method === 'POST') {
      const email = String(body?.email || '').trim().toLowerCase();
      const password = String(body?.password || '');
      const displayName = body?.data?.display_name || email.split('@')[0];
      if (!email || !email.includes('@')) {
        return json(400, { error: 'validation_failed', msg: 'Please provide a valid email address.' });
      }
      if (password.length < 6) {
        return json(422, { error: 'weak_password', msg: 'Password should be at least 6 characters.' });
      }
      if (state.usersByEmail.has(email)) {
        return json(400, { error: 'user_already_exists', msg: 'User already registered.' });
      }
      const u = makeUserRecord({ email, password, displayName });
      return json(200, issueSession(u));
    }

    if (pathname === '/auth/v1/token' && method === 'POST') {
      const grantType = url.searchParams.get('grant_type');
      if (grantType === 'password') {
        const email = String(body?.email || '').trim().toLowerCase();
        const password = String(body?.password || '');
        const u = state.usersByEmail.get(email);
        if (!u || u.password !== password) {
          return json(400, { error: 'invalid_grant', error_description: 'Invalid login credentials' });
        }
        return json(200, issueSession(u));
      }
      if (grantType === 'refresh_token') {
        const rt = String(body?.refresh_token || '');
        if (state.failRefresh) {
          return json(401, { error: 'invalid_grant', error_description: 'Invalid Refresh Token: Refresh Token Not Found' });
        }
        const uid = state.refreshTokens.get(rt) || [...state.usersById.keys()][0];
        const u = uid ? state.usersById.get(uid) : null;
        if (!u) {
          return json(401, { error: 'invalid_grant', error_description: 'Invalid Refresh Token' });
        }
        state.refreshCount += 1;
        return json(200, issueSession(u));
      }
      return json(400, { error: 'unsupported_grant_type', error_description: `Unsupported grant_type: ${grantType}` });
    }

    if (pathname === '/auth/v1/recover' && method === 'POST') {
      const email = String(body?.email || '').trim().toLowerCase();
      if (!email || !email.includes('@')) {
        return json(400, { msg: 'Invalid email address' });
      }
      return json(200, {});
    }

    if (pathname === '/auth/v1/user') {
      const { user, isExpired } = authenticateRequest(req.headers());
      if (isExpired || !user) return json(401, { message: 'JWT expired', error: 'unauthorized' });

      if (method === 'GET') {
        return json(200, publicUser(user));
      }
      if (method === 'PUT') {
        if (body?.data && typeof body.data === 'object') {
          user.user_metadata = { ...user.user_metadata, ...body.data };
          if (typeof body.data.display_name === 'string') {
            const prof = state.profiles.get(user.id);
            if (prof) prof.display_name = body.data.display_name;
          }
        }
        if (typeof body?.password === 'string' && body.password.length > 0) {
          if (body.password.length < 6) {
            return json(422, { msg: 'Password should be at least 6 characters.' });
          }
          user.password = body.password;
        }
        return json(200, publicUser(user));
      }
    }

    if (pathname === '/auth/v1/logout' && method === 'POST') {
      const tok = parseBearer(req.headers());
      state.tokens.delete(tok);
      return route.fulfill({ status: 204, body: '' });
    }

    if (pathname === '/auth/v1/authorize' && method === 'GET') {
      const provider = url.searchParams.get('provider') || 'google';
      const redirectTo = url.searchParams.get('redirect_to') || '/';
      if (!state.providers[provider]) {
        return json(400, { error: 'provider_disabled', msg: `Unsupported provider: provider is not enabled` });
      }
      const email = `${provider}-learner@example.com`;
      const u =
        state.usersByEmail.get(email) ||
        makeUserRecord({ email, password: 'oauth-user-secret', displayName: `${provider[0].toUpperCase()}${provider.slice(1)} Learner` });
      const sess = issueSession(u);
      const hash = new URLSearchParams({
        access_token: sess.access_token,
        refresh_token: sess.refresh_token,
        expires_in: String(sess.expires_in),
        token_type: 'bearer',
        provider_token: `mock_${provider}_token`,
      }).toString();
      const target = `${redirectTo.split('#')[0]}#${hash}`;
      return route.fulfill({
        status: 302,
        headers: { Location: target },
        body: '',
      });
    }

    // ---- PostgREST: /rest/v1/* ----
    if (pathname.startsWith('/rest/v1/')) {
      const { user, token, isExpired } = authenticateRequest(req.headers());
      const isPublicTestsRead = pathname === '/rest/v1/tests' && method === 'GET' && (!token || token === supabaseAnonKey);
      if (isExpired || (!user && !isPublicTestsRead)) {
        return json(401, { message: 'JWT expired', code: 'PGRST301' });
      }

      if (pathname === '/rest/v1/profiles') {
        const idFilter = url.searchParams.get('id') || '';
        const targetId = idFilter.startsWith('eq.') ? idFilter.slice(3) : user.id;
        if (method === 'GET') {
          const prof = state.profiles.get(targetId);
          return json(200, prof ? [prof] : []);
        }
        if (method === 'PATCH') {
          const prof = state.profiles.get(targetId) || { id: targetId, display_name: '', role: 'student' };
          if (typeof body?.display_name === 'string') prof.display_name = body.display_name;
          state.profiles.set(targetId, prof);
          if (state.usersById.has(targetId) && typeof body?.display_name === 'string') {
            state.usersById.get(targetId).user_metadata.display_name = body.display_name;
          }
          return json(200, [prof]);
        }
      }

      if (pathname === '/rest/v1/tests') {
        if (method === 'GET') {
          const rows = state.tests.filter((t) => t.is_public || (user && t.owner_id === user.id));
          return json(200, rows);
        }
        if (method === 'POST') {
          const items = Array.isArray(body) ? body : [body];
          for (const item of items) {
            const idx = state.tests.findIndex((t) => t.id === item.id);
            const row = { ...item, owner_id: item.owner_id || user.id };
            if (idx >= 0) state.tests[idx] = row;
            else state.tests.push(row);
          }
          return json(201, items);
        }
        if (method === 'DELETE') {
          const idParam = url.searchParams.get('id') || '';
          const delId = idParam.startsWith('eq.') ? idParam.slice(3) : '';
          state.tests = state.tests.filter((t) => !(t.id === delId && t.owner_id === user.id));
          return route.fulfill({ status: 204, body: '' });
        }
      }

      if (pathname === '/rest/v1/user_items') {
        if (method === 'GET') {
          const uidParam = url.searchParams.get('user_id') || '';
          const targetUid = uidParam.startsWith('eq.') ? uidParam.slice(3) : user.id;
          const rows = [];
          for (const v of state.userItems.values()) {
            if (v.user_id === targetUid) rows.push({ store: v.store, data: v.data });
          }
          return json(200, rows);
        }
        if (method === 'POST') {
          const items = Array.isArray(body) ? body : [body];
          for (const item of items) {
            const uid = item.user_id || user.id;
            const key = `${uid}::${item.store}::${item.item_id}`;
            state.userItems.set(key, { ...item, user_id: uid });
          }
          return json(201, items);
        }
        if (method === 'DELETE') {
          const uidParam = (url.searchParams.get('user_id') || '').replace(/^eq\./, '') || user.id;
          const storeParam = (url.searchParams.get('store') || '').replace(/^eq\./, '');
          const itemParam = (url.searchParams.get('item_id') || '').replace(/^eq\./, '');
          state.userItems.delete(`${uidParam}::${storeParam}::${itemParam}`);
          return route.fulfill({ status: 204, body: '' });
        }
      }
    }

    return json(404, { error: 'not_found', path: pathname });
  });

  return {
    supabaseUrl,
    supabaseAnonKey,
    state,
    calls,
    makeUserRecord,
    issueSession,
    getCalls: (method, pathSub) =>
      calls.filter(
        (c) =>
          (!method || c.method === method.toUpperCase()) &&
          (!pathSub || c.pathname.includes(pathSub))
      ),
    resetCalls: () => {
      calls.length = 0;
    },
  };
}

// ---- Color / Quiet Luxury / Viewport / IndexedDB Helpers ------------------

export function parseColorToRgb(str) {
  if (!str) return null;
  const s = String(str).trim().toLowerCase();
  let m = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(s);
  if (m) {
    let hex = m[1];
    if (hex.length === 3 || hex.length === 4) {
      hex = hex.slice(0, 3).split('').map((c) => c + c).join('');
    }
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
    return { r, g, b, a };
  }
  m = /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(s);
  if (m) {
    const a = m[4] ? (m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4])) : 1;
    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a };
  }
  m = /^hsla?\(\s*([\d.]+)(?:deg)?\s*[,\s]\s*([\d.]+)%\s*[,\s]\s*([\d.]+)%(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(s);
  if (m) {
    const h = ((Number(m[1]) % 360) + 360) % 360;
    const sat = Number(m[2]) / 100;
    const l = Number(m[3]) / 100;
    const a = m[4] ? (m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4])) : 1;
    return { ...hslToRgb(h, sat, l), a, _hsl: { h, s: sat, l } };
  }
  return null;
}

function hslToRgb(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r1 = 0, g1 = 0, b1 = 0;
  if (h < 60) [r1, g1, b1] = [c, x, 0];
  else if (h < 120) [r1, g1, b1] = [x, c, 0];
  else if (h < 180) [r1, g1, b1] = [0, c, x];
  else if (h < 240) [r1, g1, b1] = [0, x, c];
  else if (h < 300) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];
  return { r: Math.round((r1 + m) * 255), g: Math.round((g1 + m) * 255), b: Math.round((b1 + m) * 255) };
}

export function rgbToHsl(r, g, b) {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  h *= 60;
  return { h, s, l };
}

export function isVioletColorString(str) {
  const parsed = parseColorToRgb(str);
  if (!parsed || parsed.a === 0) return false;
  const { h, s, l } = parsed._hsl || rgbToHsl(parsed.r, parsed.g, parsed.b);
  return h >= 250 && h <= 315 && s > 0.12 && l > 0.08 && l < 0.95;
}

export async function inspectQuietLuxuryComputed(page) {
  const data = await page.evaluate(() => {
    const rootStyle = getComputedStyle(document.documentElement);
    const bodyStyle = getComputedStyle(document.body);
    const tokens = {
      bg: rootStyle.getPropertyValue('--bg').trim(),
      ink: rootStyle.getPropertyValue('--ink').trim(),
      primary: rootStyle.getPropertyValue('--primary').trim(),
      accent: rootStyle.getPropertyValue('--accent').trim(),
    };
    const colors = [];
    const seen = new Set();
    const colorProps = [
      'color',
      'backgroundColor',
      'borderTopColor',
      'borderRightColor',
      'borderBottomColor',
      'borderLeftColor',
      'outlineColor',
      'textDecorationColor',
      'fill',
      'stroke',
    ];
    const tokenColorProps = ['backgroundImage', 'boxShadow', 'textShadow'];
    const colorTokenRe = /(?:rgba?|hsla?)\([^)]+\)|#[0-9a-fA-F]{3,8}\b/gi;
    const nodes = document.querySelectorAll('body, body *');
    for (let i = 0; i < nodes.length; i++) {
      const el = nodes[i];
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      for (const prop of colorProps) {
        const val = cs[prop];
        if (val && val !== 'none' && val !== 'rgba(0, 0, 0, 0)' && val !== 'transparent') {
          const key = `${prop}|${val}`;
          if (!seen.has(key)) {
            seen.add(key);
            colors.push({ tag: el.tagName, prop, val });
          }
        }
      }
      for (const prop of tokenColorProps) {
        const raw = cs[prop];
        if (!raw || raw === 'none') continue;
        colorTokenRe.lastIndex = 0;
        let m;
        while ((m = colorTokenRe.exec(raw)) !== null) {
          const val = m[0];
          const key = `${prop}|${val}`;
          if (!seen.has(key)) {
            seen.add(key);
            colors.push({ tag: el.tagName, prop, val });
          }
        }
      }
    }
    return {
      bodyBg: bodyStyle.backgroundColor,
      bodyInk: bodyStyle.color,
      tokens,
      colors,
    };
  });

  const violetHits = data.colors.filter((c) => isVioletColorString(c.val));
  return { ...data, violetHits };
}

export function assertQuietLuxuryComputed(res, label = 'page') {
  assert.equal(
    res.bodyBg,
    QUIET_LUXURY.bgRgb,
    `${label}: body backgroundColor should be ${QUIET_LUXURY.bgRgb} (#F7F4EE), got ${res.bodyBg}`
  );
  assert.equal(
    res.bodyInk,
    QUIET_LUXURY.inkRgb,
    `${label}: body color should be ${QUIET_LUXURY.inkRgb} (#20201E), got ${res.bodyInk}`
  );
  assert.equal(
    res.tokens.bg.toLowerCase(),
    QUIET_LUXURY.bgHex,
    `${label}: --bg token should be #F7F4EE, got "${res.tokens.bg}"`
  );
  assert.equal(
    res.tokens.ink.toLowerCase(),
    QUIET_LUXURY.inkHex,
    `${label}: --ink token should be #20201E, got "${res.tokens.ink}"`
  );
  assert.equal(
    res.tokens.primary.toLowerCase(),
    QUIET_LUXURY.primaryHex,
    `${label}: --primary token should be #30312F, got "${res.tokens.primary}"`
  );
  assert.equal(
    res.tokens.accent.toLowerCase(),
    QUIET_LUXURY.accentHex,
    `${label}: --accent token should be #B08D57, got "${res.tokens.accent}"`
  );
  assert.deepEqual(
    res.violetHits,
    [],
    `${label}: detected violet computed colors: ${JSON.stringify(res.violetHits.slice(0, 5))}`
  );
}

export async function assertNoHorizontalOverflow(page, label = 'page') {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  assert.ok(
    metrics.scrollWidth <= metrics.innerWidth,
    `${label}: horizontal overflow detected (scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth})`
  );
}

// ---- IndexedDB Helpers ('reading-room' v1) --------------------------------

export async function readIndexedDBStore(page, storeName) {
  return page.evaluate(
    (targetStore) =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open('reading-room', 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          const stores = {
            tests: 'id',
            attempts: 'id',
            vocab: 'id',
            marks: 'id',
            cache: 'key',
            mistakes: 'id',
            settings: 'key',
          };
          for (const [name, keyPath] of Object.entries(stores)) {
            if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath });
          }
        };
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(targetStore)) {
            db.close();
            return resolve([]);
          }
          const tx = db.transaction(targetStore, 'readonly');
          const getAll = tx.objectStore(targetStore).getAll();
          getAll.onsuccess = () => {
            const out = getAll.result || [];
            db.close();
            resolve(out);
          };
          getAll.onerror = () => {
            db.close();
            reject(getAll.error);
          };
        };
      }),
    storeName
  );
}

export async function seedIndexedDB(page, recordsByStore) {
  return page.evaluate(
    (payload) =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open('reading-room', 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          const stores = {
            tests: 'id',
            attempts: 'id',
            vocab: 'id',
            marks: 'id',
            cache: 'key',
            mistakes: 'id',
            settings: 'key',
          };
          for (const [name, keyPath] of Object.entries(stores)) {
            if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath });
          }
        };
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const storeNames = Object.keys(payload).filter((s) => db.objectStoreNames.contains(s));
          if (!storeNames.length) {
            db.close();
            return resolve();
          }
          const tx = db.transaction(storeNames, 'readwrite');
          for (const name of storeNames) {
            const os = tx.objectStore(name);
            for (const rec of payload[name] || []) os.put(rec);
          }
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => {
            db.close();
            reject(tx.error);
          };
          tx.onabort = () => {
            db.close();
            reject(tx.error);
          };
        };
      }),
    recordsByStore
  );
}

// ---- Resilient Opaque-Box UI Helpers --------------------------------------

export async function getAlertText(page) {
  return page.evaluate(() => {
    const els = [...document.querySelectorAll('[role="alert"], [aria-live="polite"], [aria-live="assertive"]')];
    return els
      .map((el) => el.textContent?.trim() || '')
      .filter(Boolean)
      .join(' | ');
  });
}

export function pathnameOf(url) {
  return new URL(url).pathname;
}
