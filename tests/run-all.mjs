import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_ROOT, launchBrowser, startAppServer } from './lib/harness.mjs';
import * as routingSuite from './e2e-routing-static.mjs';
import * as validationSuite from './e2e-validation-edge.mjs';
import * as authSuite from './e2e-auth-flows.mjs';
import * as uiSuite from './e2e-ui-reading.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const SUITES = [
  { tier: 1, key: 'routing', label: 'Tier 1: Routing, Static, Tokens & SEO', mod: routingSuite },
  { tier: 2, key: 'validation', label: 'Tier 2: Validation, Boundaries & Error Handling', mod: validationSuite },
  { tier: 3, key: 'auth', label: 'Tier 3: Auth, OAuth, Account & Guest-to-Cloud Flows', mod: authSuite },
  { tier: 4, key: 'ui', label: 'Tier 4: Real-World UI, Responsive & Reading Regression', mod: uiSuite },
];

const USAGE =
  'Usage: node tests/run-all.mjs [--tier=1,2,3,4] [--suite=routing,validation,auth,ui] [--self-test] [--verbose|-v]';

function parseArgs(argv) {
  const opts = {
    tiers: null,
    suites: null,
    selfTest: false,
    verbose: false,
  };
  for (const arg of argv) {
    if (arg === '--self-test') opts.selfTest = true;
    else if (arg === '--verbose' || arg === '-v') opts.verbose = true;
    else if (arg.startsWith('--tier=')) {
      const vals = arg.slice(7).split(',').map((n) => Number(n.trim())).filter(Boolean);
      if (!vals.length || vals.some((n) => !Number.isInteger(n))) {
        console.error(`Invalid --tier argument: ${arg}\n${USAGE}`);
        process.exit(2);
      }
      opts.tiers = new Set(vals);
    } else if (arg.startsWith('--suite=')) {
      const vals = arg.slice(8).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
      if (!vals.length) {
        console.error(`Invalid --suite argument: ${arg}\n${USAGE}`);
        process.exit(2);
      }
      opts.suites = new Set(vals);
    } else {
      console.error(`Unknown CLI flag/argument: ${arg}\n${USAGE}`);
      process.exit(2);
    }
  }
  return opts;
}

// ---- Synthetic Contract-Compliant Self-Test Fixture Server ----------------

async function startSelfTestFixture() {
  const homeBase = process.env.USERPROFILE || os.homedir() || process.env.LOCALAPPDATA;
  const tmpBase =
    process.env.TEAMWORK_TMP ||
    (homeBase ? join(homeBase, '.gemini', 'antigravity', 'scratch', 'teamwork_tmp') : os.tmpdir());
  const tmpRoot = join(tmpBase, `e2e_selftest_${process.pid}_${Date.now()}`);
  mkdirSync(join(tmpRoot, 'css'), { recursive: true });
  mkdirSync(join(tmpRoot, 'js'), { recursive: true });

  const tokensCss = `
:root {
  --bg: #F7F4EE;
  --surface: #FFFFFF;
  --surface-alt: #EFEAE0;
  --ink: #20201E;
  --primary: #30312F;
  --accent: #B08D57;
  --font-ui: "Host Grotesk", system-ui, sans-serif;
  --font-mono: "JetBrains Mono", monospace;
  --font-read: "Newsreader", Georgia, serif;
}
html[data-theme="dark"] {
  --bg: #181715;
  --surface: #21201D;
  --ink: #F7F4EE;
  --primary: #EFEAE0;
  --accent: #B08D57;
}
*, *::before, *::after { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: var(--bg);
  color: var(--ink);
  font-family: var(--font-ui);
  max-width: 100%;
  overflow-x: hidden;
}
a { color: var(--primary); }
button, .btn {
  background: var(--primary);
  color: #F7F4EE;
  border: 1px solid var(--accent);
  padding: 8px 14px;
  cursor: pointer;
}
.card { background: var(--surface); border: 1px solid rgba(32, 32, 30, 0.14); padding: 16px; margin: 12px 0; }
.layout { display: flex; gap: 16px; min-height: 100vh; }
.sidebar { width: 220px; background: var(--surface-alt); padding: 12px; flex-shrink: 0; }
.sidebar.collapsed { display: none; }
.main { flex: 1; min-width: 0; padding: 16px; }
@media (max-width: 720px) {
  .layout { flex-direction: column; }
  .sidebar { width: 100%; }
}
`;
  const pageCss = `.wrap { max-width: 960px; margin: 0 auto; padding: 20px; color: var(--ink); background: var(--bg); }\n`;
  writeFileSync(join(tmpRoot, 'css', 'tokens.css'), tokensCss);
  writeFileSync(join(tmpRoot, 'css', 'pages.css'), pageCss);
  writeFileSync(join(tmpRoot, 'css', 'auth.css'), pageCss);
  writeFileSync(join(tmpRoot, 'css', 'landing.css'), pageCss);
  writeFileSync(join(tmpRoot, 'css', 'dashboard.css'), pageCss);
  writeFileSync(join(tmpRoot, 'css', 'app.css'), pageCss);

  writeFileSync(join(tmpRoot, 'package.json'), JSON.stringify({ name: 'reading-room-selftest', private: true, type: 'module' }, null, 2));
  writeFileSync(
    join(tmpRoot, 'vercel.json'),
    JSON.stringify(
      {
        cleanUrls: true,
        rewrites: [
          { source: '/api/(.*)', destination: '/api/$1' },
          { source: '/dashboard/reading', destination: '/dashboard/reading/index.html' },
          { source: '/dashboard/reading/', destination: '/dashboard/reading/index.html' },
          { source: '/auth/reset', destination: '/auth/index.html' },
          { source: '/auth/callback', destination: '/auth/index.html' },
          { source: '/login', destination: '/auth/index.html' },
          { source: '/register', destination: '/auth/index.html' },
        ],
        headers: [{ source: '/api/(.*)', headers: [{ key: 'Cache-Control', value: 'no-store' }] }],
      },
      null,
      2
    )
  );

  const headTags = (title, canonicalPath, extraCss) => `
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title}</title>
  <meta name="description" content="${title} — Reading Room IELTS Reading Lab" />
  <link rel="canonical" href="http://127.0.0.1${canonicalPath}" />
  <meta property="og:title" content="${title}" />
  <meta property="og:description" content="${title} — Reading Room" />
  <meta property="og:type" content="website" />
  <meta property="og:url" content="http://127.0.0.1${canonicalPath}" />
  <meta name="twitter:card" content="summary" />
  <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  <meta name="theme-color" content="#F7F4EE" />
  <script>try{if(localStorage.getItem('rr-theme')==='dark')document.documentElement.setAttribute('data-theme','dark');}catch{}</script>
  <link rel="stylesheet" href="/css/tokens.css" />
  <link rel="stylesheet" href="${extraCss}" />
`;

  const notFoundHtml = `<!doctype html><html lang="en"><head>${headTags('Page Not Found — Reading Room', '/404', '/css/pages.css')}</head><body><main class="wrap"><h1>404 Not Found</h1><p>Page missing.</p><a href="/">Back to Home</a> <a href="/dashboard">Go to Dashboard</a></main></body></html>`;
  writeFileSync(join(tmpRoot, '404.html'), notFoundHtml);

  // Write valid contract JS stubs for Tier 1 static checks
  writeFileSync(
    join(tmpRoot, 'js', 'auth.js'),
    [
      'export async function initAuth(){}',
      'export async function signUp(){}',
      'export async function signIn(){}',
      'export async function signOut(){}',
      'export async function refreshSession(){}',
      'export function getConfigStatus(){ return {}; }',
      'export async function getAuthSettings(){ return fetch("/auth/v1/settings").then(r=>r.json()); }',
      'export async function resetPasswordForEmail(){}',
      'export async function updateProfile(){}',
      'export async function updatePassword(){}',
      'export async function signInWithOAuth(){ return { url: "/auth/v1/authorize" }; }',
      'export async function handleAuthCallback(){}',
      'export async function ensureValidSession(){ return true; }',
      'export async function cloudPushLocalGuestData(){}',
      'export async function syncNow(){}',
      'export function getSyncStatus(){ return { state: "idle" }; }',
      'export function onSyncChange(){ return () => {}; }',
    ].join('\n')
  );
  writeFileSync(
    join(tmpRoot, 'js', 'auth-ui.js'),
    'export function openAuthModal(){}\nexport function openAccountModal(){}\nexport function mountAuthPage(){}\n'
  );
  writeFileSync(
    join(tmpRoot, 'js', 'db.js'),
    "// reading-room\nconst STORES = { tests:'id', attempts:'id', vocab:'id', marks:'id', cache:'key', mistakes:'id', settings:'key' };\nexport { STORES };\n"
  );
  writeFileSync(join(tmpRoot, 'js', 'sample.js'), 'export const SAMPLE_ID = "sample_vertical_forests";\n');

  const idbHelpersScript = `
    function openRR(){
      return new Promise((res,rej)=>{
        const r = indexedDB.open('reading-room', 1);
        r.onupgradeneeded = ()=>{
          const db = r.result;
          for (const [k,kp] of [['tests','id'],['attempts','id'],['vocab','id'],['marks','id'],['cache','key'],['mistakes','id'],['settings','key']]){
            if(!db.objectStoreNames.contains(k)) db.createObjectStore(k,{keyPath:kp});
          }
        };
        r.onsuccess=()=>res(r.result); r.onerror=()=>rej(r.error);
      });
    }
    async function idbAll(s){ const db=await openRR(); return new Promise((res,rej)=>{ const q=db.transaction(s,'readonly').objectStore(s).getAll(); q.onsuccess=()=>{db.close();res(q.result||[]);}; q.onerror=()=>rej(q.error); }); }
    async function idbPut(s,v){ const db=await openRR(); return new Promise((res,rej)=>{ const tx=db.transaction(s,'readwrite'); tx.objectStore(s).put(v); tx.oncomplete=()=>{db.close();res();}; tx.onerror=()=>rej(tx.error); }); }
  `;

  writeFileSync(
    join(tmpRoot, 'js', 'app.js'),
    `const NAV = ["Overview","Library","Import HTML","Vocabulary","Drills & Mistakes","Analytics","AI & Settings"];
const BACK="/dashboard";
export { NAV, BACK };
${idbHelpersScript}
try { await fetch('/api/config'); } catch {}
const sb = document.getElementById('sidebar');
const toggle = document.getElementById('toggle-nav');
if (sb && toggle) {
  toggle.onclick = () => {
    const exp = toggle.getAttribute('aria-expanded') === 'true';
    toggle.setAttribute('aria-expanded', String(!exp));
    sb.classList.toggle('collapsed', exp);
  };
  const wv = document.getElementById('workspace-view');
  const examRoot = document.getElementById('exam-root');
  const appShell = document.getElementById('app-shell');

  async function renderOverview() {
    const tests = await idbAll('tests');
    const list = tests.map(t => '<li>' + t.title + '</li>').join('');
    wv.innerHTML = '<h1>Reading Overview</h1><button id="sample-btn" type="button">Try Sample Passage</button><ul>' + list + '</ul>';
    document.getElementById('sample-btn').onclick = async () => {
      await idbPut('tests', { id: 'sample_vertical_forests', title: 'Sample Academic Practice — Vertical Forests & Urban Cooling', kind: 'academic', totalQuestions: 10 });
      startPractice();
    };
  }
  function startPractice() {
    appShell.hidden = true;
    examRoot.hidden = false;
    examRoot.innerHTML = \`
      <div class="wrap">
        <h2>Vertical Forests: Reclaiming the Urban Canopy</h2>
        <fieldset><legend>Q1</legend><label><input type="radio" name="rq_1" value="TRUE" /> TRUE</label><label><input type="radio" name="rq_1" value="FALSE" /> FALSE</label></fieldset>
        <label for="q-anchor-8">Q8</label><input id="q-anchor-8" type="text" placeholder="8" />
        <button id="finish-btn" type="button">Finish Test</button>
        <div id="finish-modal"></div>
      </div>
    \`;
    document.getElementById('finish-btn').onclick = () => {
      document.getElementById('finish-modal').innerHTML = '<div role="dialog" class="card"><p>Finish test and see results?</p><button id="submit-btn" type="button">Submit test</button></div>';
      document.getElementById('submit-btn').onclick = async () => {
        await idbPut('attempts', { id: 'att_1', testId: 'sample_vertical_forests', finishedAt: Date.now(), score: 2, total: 10 });
        examRoot.innerHTML = '<div class="wrap"><div class="review-strip">Score: 2 / 10 — Band 4.0</div></div>';
      };
    };
  }
  document.querySelectorAll('[data-tab]').forEach(btn => {
    btn.onclick = () => {
      document.getElementById('active-tab-title').textContent = btn.textContent;
      if (btn.dataset.tab === 'overview') renderOverview();
      else wv.innerHTML = '<h2>' + btn.textContent + '</h2><button id="sample-btn" type="button">Load Sample Test</button>';
    };
  });
  await renderOverview();
}
`
  );
  writeFileSync(join(tmpRoot, 'js', 'dashboard.js'), 'export const MODULES = ["Reading","Listening","Writing","Speaking"];\n');

  const landingHtml = `<!doctype html><html lang="en"><head>${headTags('Reading Room — IELTS Reading Lab', '/', '/css/landing.css')}</head><body>
    <main class="wrap">
      <h1>Reading Room</h1>
      <p>Focused IELTS Academic & General Training reading preparation.</p>
      <nav>
        <a href="/auth?mode=signin">Sign In</a>
        <a href="/auth?mode=register">Register</a>
        <a href="/dashboard">Open Dashboard (Guest)</a>
      </nav>
    </main>
  </body></html>`;

  const privacyHtml = `<!doctype html><html lang="en"><head>${headTags('Privacy Policy — Reading Room', '/privacy', '/css/pages.css')}</head><body>
    <main class="wrap"><h1>Privacy Policy</h1><p>Reading Room stores data locally in IndexedDB, optionally syncs to Supabase when signed in, and uses AI and dictionary APIs on request.</p><a href="/">Home</a> <a href="/dashboard">Dashboard</a></main>
  </body></html>`;

  const termsHtml = `<!doctype html><html lang="en"><head>${headTags('Terms of Service — Reading Room', '/terms', '/css/pages.css')}</head><body>
    <main class="wrap"><h1>Terms of Service</h1><p>Terms for Reading Room IELTS Reading Lab.</p><a href="/">Home</a> <a href="/dashboard">Dashboard</a></main>
  </body></html>`;

  const authHtml = `<!doctype html><html lang="en"><head>${headTags('Account & Sign In — Reading Room', '/auth', '/css/auth.css')}</head><body>
    <main class="wrap" id="auth-root"></main>
    <script type="module">
      ${idbHelpersScript}
      const root = document.getElementById('auth-root');
      let cfg = { supabaseUrl: '', supabaseAnonKey: '' };
      let cfgFailed = false;
      try { const r = await fetch('/api/config'); if (r.ok) cfg = await r.json(); else cfgFailed = true; } catch { cfgFailed = true; }
      const cloudOk = !!(cfg.supabaseUrl && cfg.supabaseAnonKey);
      const getSess = () => { try { return JSON.parse(localStorage.getItem('rr-auth-session')||'null'); } catch { return null; } };
      const setSess = (s) => { if(s) localStorage.setItem('rr-auth-session', JSON.stringify(s)); else localStorage.removeItem('rr-auth-session'); };
      const safeNext = () => {
        const n = new URLSearchParams(location.search).get('next') || '';
        return n.startsWith('/') && !n.startsWith('//') ? n : '/dashboard';
      };

      async function pushGuest(s) {
        if (!cloudOk || !s?.user?.id) return;
        const h = { 'Content-Type': 'application/json', apikey: cfg.supabaseAnonKey, Authorization: 'Bearer ' + s.access_token, Prefer: 'resolution=merge-duplicates' };
        const tests = await idbAll('tests');
        for (const t of tests) {
          if (t.ownerId && t.ownerId !== s.user.id) continue;
          await fetch(cfg.supabaseUrl + '/rest/v1/tests', { method: 'POST', headers: h, body: JSON.stringify({ id: t.id, owner_id: s.user.id, owner_name: s.user.user_metadata?.display_name || '', is_public: false, title: t.title || 'Test', data: t }) }).catch(()=>{});
        }
        for (const store of ['attempts','vocab','marks','mistakes']) {
          const items = await idbAll(store);
          for (const it of items) {
            await fetch(cfg.supabaseUrl + '/rest/v1/user_items', { method: 'POST', headers: h, body: JSON.stringify({ user_id: s.user.id, store, item_id: String(it.id), data: it, updated_at: new Date().toISOString() }) }).catch(()=>{});
          }
        }
      }

      const qp = new URLSearchParams(location.search);
      const hashStr = location.hash.startsWith('#') ? location.hash.slice(1) : '';
      const hp = new URLSearchParams(hashStr);
      let callbackErr = qp.get('error_description') || qp.get('error') || hp.get('error_description') || '';

      let mode = qp.get('mode') || (location.pathname.includes('/register') ? 'register' : location.pathname.includes('/reset') ? 'reset' : 'signin');
      if (hp.get('type') === 'recovery' && hp.get('access_token')) mode = 'reset';
      if (hp.get('access_token') && hp.get('type') !== 'recovery') {
        const tok = hp.get('access_token');
        const ref = hp.get('refresh_token');
        if (cloudOk) {
          const ur = await fetch(cfg.supabaseUrl + '/auth/v1/user', { headers: { apikey: cfg.supabaseAnonKey, Authorization: 'Bearer ' + tok } });
          if (ur.ok) {
            const user = await ur.json();
            const s = { access_token: tok, refresh_token: ref, expires_at: Math.floor(Date.now()/1000)+3600, user };
            setSess(s);
            history.replaceState(null, '', location.pathname);
            await pushGuest(s);
            location.replace(safeNext());
          }
        }
      }

      if (mode === 'account' && !getSess()) mode = 'signin';

      function render() {
        const s = getSess();
        if (mode === 'account' && s) {
          root.innerHTML = \`
            <h1>Account Settings</h1>
            <p>\${s.user.email}</p>
            <div id="banner" role="alert"></div>
            <form id="name-form" novalidate>
              <label for="dn">Display Name</label>
              <input id="dn" type="text" value="\${s.user.user_metadata?.display_name || ''}" />
              <button type="submit">Update Profile</button>
            </form>
            <form id="pw-form" novalidate>
              <label for="npw">New Password</label>
              <input id="npw" type="password" />
              <label for="cpw">Confirm Password</label>
              <input id="cpw" type="password" />
              <button type="submit">Change Password</button>
            </form>
            <p id="sync-status">Sync status: Idle</p>
            <button id="sync-btn" type="button">Sync Now</button>
            <button id="logout-btn" type="button">Sign Out</button>
          \`;
          const banner = document.getElementById('banner');
          const authFetch = async (url, init) => {
            let cur = getSess();
            let res = await fetch(url, { ...init, headers: { ...(init.headers||{}), apikey: cfg.supabaseAnonKey, Authorization: 'Bearer ' + cur.access_token } });
            if (res.status === 401 && cur.refresh_token) {
              const rr = await fetch(cfg.supabaseUrl + '/auth/v1/token?grant_type=refresh_token', { method: 'POST', headers: { 'Content-Type':'application/json', apikey: cfg.supabaseAnonKey }, body: JSON.stringify({ refresh_token: cur.refresh_token }) });
              if (rr.ok) {
                cur = await rr.json(); setSess(cur);
                res = await fetch(url, { ...init, headers: { ...(init.headers||{}), apikey: cfg.supabaseAnonKey, Authorization: 'Bearer ' + cur.access_token } });
              }
            }
            return res;
          };
          document.getElementById('name-form').onsubmit = async (e) => {
            e.preventDefault();
            const dn = document.getElementById('dn').value.trim();
            if (!dn) { document.getElementById('dn').setAttribute('aria-invalid','true'); banner.textContent = 'Display name required'; return; }
            const r1 = await authFetch(cfg.supabaseUrl + '/auth/v1/user', { method: 'PUT', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ data: { display_name: dn } }) });
            await authFetch(cfg.supabaseUrl + '/rest/v1/profiles?id=eq.' + s.user.id, { method: 'PATCH', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ display_name: dn }) });
            if (r1.ok) { const u = await r1.json(); const cur = getSess(); cur.user = u; setSess(cur); banner.textContent = 'Profile updated'; }
          };
          document.getElementById('pw-form').onsubmit = async (e) => {
            e.preventDefault();
            const p1 = document.getElementById('npw').value;
            const p2 = document.getElementById('cpw').value;
            if (p1.length < 6 || p1 !== p2) { document.getElementById('npw').setAttribute('aria-invalid','true'); banner.textContent = 'Passwords must match and be at least 6 characters'; return; }
            const r = await authFetch(cfg.supabaseUrl + '/auth/v1/user', { method: 'PUT', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ password: p1 }) });
            if (r.ok) banner.textContent = 'Password updated';
          };
          document.getElementById('sync-btn').onclick = async () => {
            await pushGuest(getSess());
            await authFetch(cfg.supabaseUrl + '/rest/v1/tests?select=id,owner_id,owner_name,is_public,data', { method: 'GET' });
            document.getElementById('sync-status').textContent = 'Sync status: Synced';
          };
          document.getElementById('logout-btn').onclick = async () => {
            await fetch(cfg.supabaseUrl + '/auth/v1/logout', { method: 'POST', headers: { apikey: cfg.supabaseAnonKey, Authorization: 'Bearer ' + getSess().access_token } }).catch(()=>{});
            setSess(null); mode = 'signin'; render();
          };
          return;
        }

        if (mode === 'reset') {
          root.innerHTML = \`
            <h1>Reset Password</h1>
            <div id="banner" role="alert"></div>
            <form id="reset-form" novalidate>
              <label for="npw">New Password</label>
              <input id="npw" type="password" />
              <label for="cpw">Confirm Password</label>
              <input id="cpw" type="password" />
              <button type="submit">Update Password</button>
            </form>
          \`;
          document.getElementById('reset-form').onsubmit = async (e) => {
            e.preventDefault();
            const p1 = document.getElementById('npw').value;
            const p2 = document.getElementById('cpw').value;
            const banner = document.getElementById('banner');
            if (p1.length < 6 || p1 !== p2) { document.getElementById('npw').setAttribute('aria-invalid','true'); banner.textContent = 'Password must be at least 6 characters and match'; return; }
            const tok = hp.get('access_token') || '';
            const res = await fetch(cfg.supabaseUrl + '/auth/v1/user', { method: 'PUT', headers: { 'Content-Type':'application/json', apikey: cfg.supabaseAnonKey, Authorization: 'Bearer ' + tok }, body: JSON.stringify({ password: p1 }) });
            if (res.ok) { history.replaceState(null, '', location.pathname); banner.textContent = 'Password updated successfully'; }
          };
          return;
        }

        root.innerHTML = \`
          <h1>\${mode === 'register' ? 'Register' : mode === 'forgot' ? 'Forgot Password' : 'Sign In'}</h1>
          \${cfgFailed ? '<p role="status">Cloud service is currently offline or unavailable. You can continue in Guest mode with local storage.</p>' : (!cloudOk ? '<p role="status">Cloud accounts are not configured yet. Continue in Guest mode.</p>' : '')}
          <div id="banner" role="alert">\${callbackErr}</div>
          <div>
            <button type="button" data-m="signin">Sign In</button>
            <button type="button" data-m="register">Register</button>
            <button type="button" data-m="forgot">Forgot Password</button>
          </div>
          <form id="auth-form" novalidate>
            \${mode === 'register' ? '<label for="dn">Display Name</label><input id="dn" type="text" />' : ''}
            <label for="em">Email</label>
            <input id="em" type="email" />
            \${mode !== 'forgot' ? '<label for="pw">Password</label><input id="pw" type="password" />' : ''}
            \${mode === 'register' ? '<label for="cpw">Confirm Password</label><input id="cpw" type="password" />' : ''}
            <button type="submit">\${mode === 'register' ? 'Create Account' : mode === 'forgot' ? 'Send Reset Link' : 'Sign In'}</button>
          </form>
          <div>
            <button type="button" id="oauth-google">Continue with Google</button>
            <button type="button" id="oauth-github">Continue with GitHub</button>
          </div>
        \`;
        root.querySelectorAll('[data-m]').forEach(b => b.onclick = () => { mode = b.dataset.m; callbackErr = ''; render(); });
        const banner = document.getElementById('banner');
        const doOAuth = async (prov) => {
          if (!cloudOk) { banner.textContent = 'Cloud accounts are not configured'; return; }
          try {
            const sr = await fetch(cfg.supabaseUrl + '/auth/v1/settings', { headers: { apikey: cfg.supabaseAnonKey } });
            if (sr.ok) {
              const st = await sr.json();
              if (!st.external?.[prov]) { banner.textContent = prov + ' provider is not enabled yet'; return; }
            }
          } catch {}
          location.href = cfg.supabaseUrl + '/auth/v1/authorize?provider=' + prov + '&redirect_to=' + encodeURIComponent(location.origin + '/auth/callback');
        };
        document.getElementById('oauth-google').onclick = () => doOAuth('google');
        document.getElementById('oauth-github').onclick = () => doOAuth('github');
        document.getElementById('auth-form').onsubmit = async (e) => {
          e.preventDefault();
          root.querySelectorAll('[aria-invalid]').forEach(el => el.removeAttribute('aria-invalid'));
          banner.textContent = '';
          const emEl = document.getElementById('em');
          const em = emEl.value.trim();
          if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(em)) { emEl.setAttribute('aria-invalid','true'); banner.textContent = 'Enter a valid email address'; return; }
          if (!cloudOk) { banner.textContent = 'Cloud accounts are not configured on this server yet'; return; }
          if (mode === 'forgot') {
            const r = await fetch(cfg.supabaseUrl + '/auth/v1/recover', { method: 'POST', headers: { 'Content-Type':'application/json', apikey: cfg.supabaseAnonKey }, body: JSON.stringify({ email: em }) });
            if (r.ok) banner.textContent = 'Check your email for a reset link';
            return;
          }
          const pwEl = document.getElementById('pw');
          const pw = pwEl.value;
          if (mode === 'signin') {
            if (!pw) { pwEl.setAttribute('aria-invalid','true'); banner.textContent = 'Password is required'; return; }
            const r = await fetch(cfg.supabaseUrl + '/auth/v1/token?grant_type=password', { method: 'POST', headers: { 'Content-Type':'application/json', apikey: cfg.supabaseAnonKey }, body: JSON.stringify({ email: em, password: pw }) });
            const d = await r.json().catch(()=>({}));
            if (!r.ok) { banner.textContent = d.error_description || 'Invalid login credentials'; return; }
            setSess(d); await pushGuest(d); location.href = safeNext();
          } else {
            const cpwEl = document.getElementById('cpw');
            const cpw = cpwEl.value;
            if (pw.length < 6 || pw !== cpw) { pwEl.setAttribute('aria-invalid','true'); if (pw !== cpw) cpwEl.setAttribute('aria-invalid','true'); banner.textContent = 'Password must be at least 6 characters and match'; return; }
            const dn = document.getElementById('dn').value.trim();
            const r = await fetch(cfg.supabaseUrl + '/auth/v1/signup', { method: 'POST', headers: { 'Content-Type':'application/json', apikey: cfg.supabaseAnonKey }, body: JSON.stringify({ email: em, password: pw, data: { display_name: dn } }) });
            const d = await r.json().catch(()=>({}));
            if (!r.ok) { banner.textContent = d.msg || 'Sign up failed'; return; }
            setSess(d); await pushGuest(d); location.href = safeNext();
          }
        };
      }
      render();
    </script>
  </body></html>`;

  const dashboardHtml = `<!doctype html><html lang="en"><head>${headTags('Dashboard — Reading Room', '/dashboard', '/css/dashboard.css')}</head><body>
    <main class="wrap">
      <header style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;">
        <h1>IELTS Dashboard</h1>
        <div id="user-bar"></div>
      </header>
      <section>
        <div class="card"><h2>Reading</h2><p>Active Academic & GT Reading Lab</p><a href="/dashboard/reading/">Open Reading</a></div>
        <div class="card"><h2>Listening</h2><p>Coming soon</p></div>
        <div class="card"><h2>Writing</h2><p>Coming soon</p></div>
        <div class="card"><h2>Speaking</h2><p>Coming soon</p></div>
      </section>
      <div id="acct-modal"></div>
    </main>
    <script type="module">
      let cfg = { supabaseUrl: '', supabaseAnonKey: '' };
      try { const r = await fetch('/api/config'); if (r.ok) cfg = await r.json(); } catch {}
      let sess = null;
      try { sess = JSON.parse(localStorage.getItem('rr-auth-session')||'null'); } catch { sess = null; }
      if (sess?.expires_at && Date.now() > sess.expires_at * 1000 - 300000 && sess.refresh_token && cfg.supabaseUrl) {
        const rr = await fetch(cfg.supabaseUrl + '/auth/v1/token?grant_type=refresh_token', { method: 'POST', headers: { 'Content-Type':'application/json', apikey: cfg.supabaseAnonKey }, body: JSON.stringify({ refresh_token: sess.refresh_token }) });
        if (rr.ok) { sess = await rr.json(); localStorage.setItem('rr-auth-session', JSON.stringify(sess)); }
        else { sess = null; localStorage.removeItem('rr-auth-session'); }
      }
      const bar = document.getElementById('user-bar');
      if (sess?.user) {
        const btn = document.createElement('button');
        btn.textContent = sess.user.user_metadata?.display_name || sess.user.email || 'Account';
        btn.onclick = () => {
          const m = document.getElementById('acct-modal');
          m.innerHTML = '<div role="dialog" class="card"><p>' + sess.user.email + '</p><button id="so" type="button">Sign Out</button></div>';
          document.getElementById('so').onclick = async () => {
            if (cfg.supabaseUrl) await fetch(cfg.supabaseUrl + '/auth/v1/logout', { method: 'POST', headers: { apikey: cfg.supabaseAnonKey, Authorization: 'Bearer ' + sess.access_token } }).catch(()=>{});
            localStorage.removeItem('rr-auth-session'); location.reload();
          };
        };
        bar.appendChild(btn);
      } else {
        bar.innerHTML = '<span>Guest mode</span> <a href="/auth?mode=signin">Sign In</a>';
      }
    </script>
  </body></html>`;

  const readingHtml = `<!doctype html><html lang="en"><head>${headTags('Reading Lab — Reading Room', '/dashboard/reading/', '/css/app.css')}</head><body>
    <div id="app-shell" class="layout">
      <aside id="sidebar" class="sidebar">
        <a href="/dashboard">← Dashboard</a>
        <nav aria-label="Reading Sections">
          <button type="button" data-tab="overview">Overview</button>
          <button type="button" data-tab="library">Library</button>
          <button type="button" data-tab="import">Import HTML</button>
          <button type="button" data-tab="vocab">Vocabulary</button>
          <button type="button" data-tab="drills">Drills & Mistakes</button>
          <button type="button" data-tab="analytics">Analytics</button>
          <button type="button" data-tab="settings">AI & Settings</button>
        </nav>
      </aside>
      <main class="main">
        <header>
          <button id="toggle-nav" type="button" aria-expanded="true" aria-label="Toggle sidebar">Menu</button>
          <span id="active-tab-title">Overview</span>
        </header>
        <section id="workspace-view"></section>
      </main>
    </div>
    <div id="exam-root" hidden></div>
    <script type="module" src="/js/app.js"></script>
  </body></html>`;

  const routes = new Map([
    ['/', landingHtml],
    ['/dashboard', dashboardHtml],
    ['/dashboard/', dashboardHtml],
    ['/dashboard/reading', readingHtml],
    ['/dashboard/reading/', readingHtml],
    ['/auth', authHtml],
    ['/auth/', authHtml],
    ['/auth/reset', authHtml],
    ['/auth/callback', authHtml],
    ['/login', authHtml],
    ['/register', authHtml],
    ['/privacy', privacyHtml],
    ['/privacy/', privacyHtml],
    ['/terms', termsHtml],
    ['/terms/', termsHtml],
  ]);

  let port = 0;
  const server = http.createServer((req, res) => {
    const u = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    const p = decodeURIComponent(u.pathname);
    if (p === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify({ ok: true }));
    }
    if (p === '/api/config') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify({ supabaseUrl: '', supabaseAnonKey: '', serverProviders: [] }));
    }
    if (p.startsWith('/api/')) {
      res.writeHead(404, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify({ error: 'Not found' }));
    }
    if (p === '/robots.txt') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end(`User-agent: *\nAllow: /\nSitemap: http://127.0.0.1:${port}/sitemap.xml\n`);
    }
    if (p === '/sitemap.xml') {
      res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
      return res.end(
        `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
          ['/', '/dashboard', '/dashboard/reading/', '/privacy', '/terms']
            .map((r) => `  <url><loc>http://127.0.0.1:${port}${r}</loc></url>`)
            .join('\n') +
          `\n</urlset>`
      );
    }
    if (p === '/favicon.svg') {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
      return res.end(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="#30312F"/></svg>`);
    }
    if (p.startsWith('/css/')) {
      const f = join(tmpRoot, p);
      if (existsSync(f)) {
        res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
        return res.end(readFileSync(f));
      }
    }
    if (p.startsWith('/js/')) {
      const f = join(tmpRoot, p);
      if (existsSync(f)) {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        return res.end(readFileSync(f));
      }
    }
    if (routes.has(p)) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(routes.get(p));
    }
    res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(notFoundHtml);
  });

  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  port = server.address().port;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    root: tmpRoot,
    stop: async () => {
      await new Promise((r) => server.close(r));
      rmSync(tmpRoot, { recursive: true, force: true });
    },
  };
}

// ---- Main Orchestrator ----------------------------------------------------

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const selected = SUITES.filter((s) => {
    if (opts.tiers && !opts.tiers.has(s.tier)) return false;
    if (opts.suites && !opts.suites.has(s.key)) return false;
    return true;
  });

  if (!selected.length) {
    console.error('No suites matched the specified --tier / --suite filters.');
    process.exit(2);
  }

  console.log(`\nReading Room E2E Suite (${opts.selfTest ? 'SELF-TEST MODE' : 'LIVE SERVER MODE'})`);
  console.log('='.repeat(72));

  let target = null;
  let browser = null;
  const tierSummaries = [];

  try {
    target = opts.selfTest ? await startSelfTestFixture() : await startAppServer({ root: DEFAULT_ROOT });
    console.log(`Target URL: ${target.baseUrl}`);
    console.log(`Target Root: ${target.root || DEFAULT_ROOT}\n`);

    const needsBrowser = selected.some((s) => s.tier >= 2);
    if (needsBrowser) {
      browser = await launchBrowser();
    }

    for (const suite of selected) {
      const started = Date.now();
      const out = await suite.mod.run({
        baseUrl: target.baseUrl,
        root: target.root || DEFAULT_ROOT,
        browser,
        selfTest: opts.selfTest,
      });
      const passed = out.results.filter((r) => r.passed).length;
      const failed = out.results.filter((r) => !r.passed);
      const elapsed = Date.now() - started;

      tierSummaries.push({
        tier: suite.tier,
        label: suite.label,
        total: out.results.length,
        passed,
        failed: failed.length,
        elapsed,
      });

      console.log(`[${failed.length === 0 ? 'PASS' : 'FAIL'}] ${suite.label} — ${passed}/${out.results.length} passed (${elapsed}ms)`);
      if (opts.verbose) {
        for (const r of out.results) {
          console.log(`  ${r.passed ? 'PASS' : 'FAIL'} [${r.feature}] ${r.name}`);
        }
      }
      for (const f of failed) {
        console.log(`  FAIL [${f.feature}] ${f.name}`);
        console.log(`       ${String(f.error).split('\n').slice(0, 4).join('\n       ')}`);
      }
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (target) await target.stop().catch(() => {});
  }

  console.log('\n' + '='.repeat(72));
  console.log('Summary:');
  let grandTotal = 0;
  let grandPassed = 0;
  let grandFailed = 0;
  for (const s of tierSummaries) {
    grandTotal += s.total;
    grandPassed += s.passed;
    grandFailed += s.failed;
    console.log(`  Tier ${s.tier}: ${s.passed}/${s.total} passed, ${s.failed} failed (${s.elapsed}ms)`);
  }
  console.log(`  TOTAL : ${grandPassed}/${grandTotal} passed, ${grandFailed} failed`);
  console.log('='.repeat(72) + '\n');

  process.exit(grandFailed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('Fatal E2E runner error:', err);
  process.exit(1);
});
