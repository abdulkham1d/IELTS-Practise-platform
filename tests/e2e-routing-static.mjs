import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import {
  createSuiteRunner,
  DEFAULT_ROOT,
  isVioletColorString,
} from './lib/harness.mjs';

const CANONICAL_HTML_ROUTES = [
  '/',
  '/dashboard',
  '/dashboard/',
  '/dashboard/reading',
  '/dashboard/reading/',
  '/auth',
  '/auth/',
  '/auth/reset',
  '/auth/callback',
  '/login',
  '/register',
  '/privacy',
  '/privacy/',
  '/terms',
  '/terms/',
];

const SEO_PAGE_ROUTES = [
  { path: '/', expectedStatus: 200, name: 'Landing' },
  { path: '/dashboard', expectedStatus: 200, name: 'Dashboard' },
  { path: '/dashboard/reading/', expectedStatus: 200, name: 'Reading' },
  { path: '/auth', expectedStatus: 200, name: 'Auth' },
  { path: '/privacy', expectedStatus: 200, name: 'Privacy' },
  { path: '/terms', expectedStatus: 200, name: 'Terms' },
  { path: '/nonexistent-404-page', expectedStatus: 404, name: '404' },
];

function walkFiles(dir, { excludeDirs = new Set() } = {}) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') && entry.name !== '.well-known') continue;
    if (excludeDirs.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, { excludeDirs }));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function extractColorLiterals(text) {
  const matches = [];
  const hexRe = /#[0-9a-fA-F]{3,8}\b/g;
  const fnRe = /\b(?:rgb|rgba|hsl|hsla)\(\s*[^)]+\)/gi;
  let m;
  while ((m = hexRe.exec(text)) !== null) matches.push(m[0]);
  while ((m = fnRe.exec(text)) !== null) matches.push(m[0]);
  return matches;
}

function checkRootRelativeAssetRefs(html, routeName) {
  const attrRe = /\b(?:href|src)\s*=\s*["']([^"']+)["']/gi;
  const bad = [];
  let m;
  while ((m = attrRe.exec(html)) !== null) {
    const val = m[1].trim();
    if (
      val.startsWith('css/') ||
      val.startsWith('js/') ||
      val.startsWith('./css/') ||
      val.startsWith('./js/') ||
      val === 'favicon.svg' ||
      val === './favicon.svg'
    ) {
      bad.push(val);
    }
  }
  assert.deepEqual(bad, [], `${routeName}: found broken relative asset references: ${bad.join(', ')}`);
}

function assertSeoTags(html, label) {
  assert.match(html, /<title>[^<]+<\/title>/i, `${label}: missing non-empty <title>`);
  assert.match(html, /<meta\s+[^>]*name=["']description["'][^>]*content=["'][^"']+["']/i, `${label}: missing meta description`);
  assert.match(html, /<link\s+[^>]*rel=["']canonical["'][^>]*href=["'][^"']+["']/i, `${label}: missing canonical link`);
  assert.match(html, /<meta\s+[^>]*property=["']og:title["'][^>]*content=["'][^"']+["']/i, `${label}: missing og:title`);
  assert.match(html, /<meta\s+[^>]*property=["']og:description["'][^>]*content=["'][^"']+["']/i, `${label}: missing og:description`);
  assert.match(html, /<meta\s+[^>]*property=["']og:type["'][^>]*content=["'][^"']+["']/i, `${label}: missing og:type`);
  assert.match(html, /<meta\s+[^>]*property=["']og:url["'][^>]*content=["'][^"']+["']/i, `${label}: missing og:url`);
  assert.match(html, /<meta\s+[^>]*name=["']twitter:card["'][^>]*content=["'][^"']+["']/i, `${label}: missing twitter:card`);
  assert.match(html, /<link\s+[^>]*rel=["']icon["'][^>]*href=["']\/favicon\.svg["']/i, `${label}: missing /favicon.svg link`);
}

export async function run({ baseUrl, root = DEFAULT_ROOT, selfTest = false }) {
  const { check, results } = createSuiteRunner(1, 'Tier 1 — Routing, Static, Tokens & SEO');

  // ---- F1: Canonical HTTP Routes & API Parity ----------------------------
  for (const routePath of CANONICAL_HTML_ROUTES) {
    await check('F1', `GET ${routePath} returns 200 HTML`, async () => {
      const res = await fetch(`${baseUrl}${routePath}`, { redirect: 'manual' });
      assert.equal(res.status, 200, `Expected HTTP 200 for ${routePath}, got ${res.status}`);
      const ct = res.headers.get('content-type') || '';
      assert.match(ct, /text\/html/i, `${routePath}: expected text/html Content-Type, got "${ct}"`);
      const body = await res.text();
      assert.match(body, /<!doctype html>|<html/i, `${routePath}: response is not valid HTML`);
    });
  }

  await check('F1', 'Nested /dashboard/reading/ uses root-absolute asset paths', async () => {
    const res = await fetch(`${baseUrl}/dashboard/reading/`);
    assert.equal(res.status, 200);
    checkRootRelativeAssetRefs(await res.text(), '/dashboard/reading/');
  });

  await check('F1', 'Nested /auth/reset uses root-absolute asset paths', async () => {
    const res = await fetch(`${baseUrl}/auth/reset`);
    assert.equal(res.status, 200);
    checkRootRelativeAssetRefs(await res.text(), '/auth/reset');
  });

  await check('F1', 'GET /api/health returns 200 { ok: true } with Cache-Control: no-store', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control') || '', /no-store/i);
    const json = await res.json();
    assert.equal(json.ok, true);
  });

  await check('F1', 'GET /api/config returns 200 JSON with Cache-Control: no-store', async () => {
    const res = await fetch(`${baseUrl}/api/config`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control') || '', /no-store/i);
    const json = await res.json();
    assert.equal(typeof json.supabaseUrl, 'string');
    assert.equal(typeof json.supabaseAnonKey, 'string');
    assert.ok(Array.isArray(json.serverProviders));
  });

  await check('F1', 'vercel.json is valid JSON with /api/(.*) rewrite and no-store header', async () => {
    const vercelPath = join(root, 'vercel.json');
    assert.ok(existsSync(vercelPath), 'vercel.json must exist');
    const cfg = JSON.parse(readFileSync(vercelPath, 'utf8'));
    assert.ok(Array.isArray(cfg.rewrites) && cfg.rewrites.some((r) => r.source.includes('/api/')));
    assert.ok(
      Array.isArray(cfg.headers) &&
        cfg.headers.some(
          (h) =>
            h.source.includes('/api/') &&
            h.headers?.some((kv) => kv.key.toLowerCase() === 'cache-control' && kv.value.includes('no-store'))
        ),
      'vercel.json must configure Cache-Control: no-store for /api/*'
    );
  });

  await check('F1', 'vercel.json covers canonical clean routes (/dashboard, /dashboard/reading, /auth/*, /privacy, /terms)', async () => {
    const cfg = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8'));
    const rewrites = Array.isArray(cfg.rewrites) ? cfg.rewrites : [];
    const hasCleanUrls = cfg.cleanUrls === true;
    const vercelSourceMatches = (sourcePattern, targetPath) => {
      if (typeof sourcePattern !== 'string' || !sourcePattern) return false;
      if (sourcePattern === targetPath) return true;
      const regexStr = sourcePattern
        .replace(/[.+?^${}|[\]\\]/g, '\\$&')
        .replace(/\\\(\\\.\\\*\\\)/g, '.*')
        .replace(/:([A-Za-z0-9_]+)\*/g, '.*')
        .replace(/:([A-Za-z0-9_]+)/g, '[^/]+');
      return new RegExp(`^${regexStr}$`).test(targetPath);
    };
    const assertRewriteMapsTo = (sourcePath, validDestinations) => {
      const matched = rewrites.find(
        (r) =>
          r &&
          typeof r.source === 'string' &&
          typeof r.destination === 'string' &&
          vercelSourceMatches(r.source, sourcePath) &&
          validDestinations.includes(r.destination)
      );
      assert.ok(
        matched,
        `vercel.json missing rewrite mapping ${sourcePath} -> one of [${validDestinations.join(', ')}]; got ${JSON.stringify(rewrites)}`
      );
    };

    assertRewriteMapsTo('/dashboard/reading', [
      '/dashboard/reading/index.html',
      '/dashboard/reading/index',
      '/dashboard/reading/',
    ]);
    for (const r of ['/auth/reset', '/auth/callback', '/login', '/register']) {
      assertRewriteMapsTo(r, ['/auth/index.html', '/auth/index', '/auth', '/auth/']);
    }
    if (!hasCleanUrls) {
      assertRewriteMapsTo('/dashboard', ['/dashboard/index.html', '/dashboard/index']);
      assertRewriteMapsTo('/auth', ['/auth/index.html', '/auth/index']);
      assertRewriteMapsTo('/privacy', ['/privacy/index.html', '/privacy/index']);
      assertRewriteMapsTo('/terms', ['/terms/index.html', '/terms/index']);
    }
  });

  await check('F1', 'server.mjs and vercel.json route parity verified live for /login and /register', async () => {
    for (const alias of ['/login', '/register']) {
      const res = await fetch(`${baseUrl}${alias}`);
      assert.equal(res.status, 200, `${alias} must return 200`);
      const html = await res.text();
      assert.match(html, /<!doctype html>|<html/i);
    }
  });

  // ---- F3: Legal Pages & Custom 404 --------------------------------------
  await check('F3', 'Unknown root route returns HTTP 404 HTML with links to / and /dashboard', async () => {
    const res = await fetch(`${baseUrl}/nonexistent-404-page`);
    assert.equal(res.status, 404, `Expected HTTP 404, got ${res.status}`);
    assert.match(res.headers.get('content-type') || '', /text\/html/i);
    const html = await res.text();
    assert.match(html, /href=["']\/["']/i, '404 page must link back to /');
    assert.match(html, /href=["']\/dashboard["']/i, '404 page must link back to /dashboard');
  });

  await check('F3', 'Unknown nested route /dashboard/nonexistent returns HTTP 404 HTML with recovery links', async () => {
    const res = await fetch(`${baseUrl}/dashboard/nonexistent`);
    assert.equal(res.status, 404, `Expected HTTP 404, got ${res.status}`);
    assert.match(res.headers.get('content-type') || '', /text\/html/i);
    const html = await res.text();
    assert.match(html, /href=["']\/["']/i);
    assert.match(html, /href=["']\/dashboard["']/i);
  });

  await check('F3', '404.html exists at workspace root and uses root-absolute assets', async () => {
    const p = join(root, '404.html');
    assert.ok(existsSync(p), '404.html must exist');
    checkRootRelativeAssetRefs(readFileSync(p, 'utf8'), '404.html');
  });

  await check('F3', '/privacy discloses IndexedDB, optional Supabase cloud sync, and AI/dictionary APIs', async () => {
    const res = await fetch(`${baseUrl}/privacy`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /indexeddb/i, '/privacy must mention IndexedDB');
    assert.match(html, /supabase/i, '/privacy must mention Supabase');
    assert.match(html, /dictionary|ai/i, '/privacy must mention AI/dictionary APIs');
  });

  await check('F3', '/terms renders Reading Room Terms of Service with navigation links', async () => {
    const res = await fetch(`${baseUrl}/terms`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /terms/i);
    assert.match(html, /href=["']\/["']/i);
  });

  // ---- F4: SEO & Discovery Assets ----------------------------------------
  await check('F4', 'GET /robots.txt returns 200 text/plain with User-agent and Sitemap', async () => {
    const res = await fetch(`${baseUrl}/robots.txt`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/plain/i);
    const body = await res.text();
    assert.match(body, /^User-agent:/im);
    assert.match(body, /^Sitemap:/im);
  });

  await check('F4', 'GET /sitemap.xml returns 200 application/xml with public routes', async () => {
    const res = await fetch(`${baseUrl}/sitemap.xml`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /xml/i);
    const body = await res.text();
    assert.match(body, /<urlset/i);
    for (const r of ['/dashboard', '/privacy', '/terms']) {
      assert.ok(body.includes(r), `sitemap.xml missing route ${r}`);
    }
  });

  await check('F4', 'GET /favicon.svg returns 200 image/svg+xml with valid <svg>', async () => {
    const res = await fetch(`${baseUrl}/favicon.svg`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /image\/svg\+xml/i);
    const body = await res.text();
    assert.match(body, /<svg[\s>]/i);
  });

  const titlesSeen = new Map();
  for (const pageDef of SEO_PAGE_ROUTES) {
    await check('F4', `${pageDef.name} (${pageDef.path}) includes complete SEO/OG/Twitter/favicon metadata`, async () => {
      const res = await fetch(`${baseUrl}${pageDef.path}`);
      assert.equal(res.status, pageDef.expectedStatus);
      const html = await res.text();
      assertSeoTags(html, pageDef.path);
      const m = /<title>([^<]+)<\/title>/i.exec(html);
      if (m) titlesSeen.set(pageDef.path, m[1].trim());
    });
  }

  await check('F4', 'Public pages have distinct descriptive <title> tags', async () => {
    const unique = new Set([
      titlesSeen.get('/'),
      titlesSeen.get('/dashboard'),
      titlesSeen.get('/privacy'),
      titlesSeen.get('/terms'),
    ].filter(Boolean));
    assert.equal(unique.size, 4, `Expected 4 distinct titles, got ${JSON.stringify([...titlesSeen.entries()])}`);
  });

  // ---- F2: Quiet Luxury Tokens, Theme Bootstrap & Zero-Violet Scan -------
  await check('F2', 'css/tokens.css defines Quiet Luxury primary palette (#F7F4EE, #20201E, #30312F, #B08D57)', async () => {
    const p = join(root, 'css', 'tokens.css');
    assert.ok(existsSync(p), 'css/tokens.css must exist');
    const css = readFileSync(p, 'utf8');
    assert.match(css, /--bg:\s*#f7f4ee\b/i);
    assert.match(css, /--ink:\s*#20201e\b/i);
    assert.match(css, /--primary:\s*#30312f\b/i);
    assert.match(css, /--accent:\s*#b08d57\b/i);
  });

  await check('F2', 'css/tokens.css defines typography stacks and optional html[data-theme="dark"]', async () => {
    const css = readFileSync(join(root, 'css', 'tokens.css'), 'utf8');
    assert.match(css, /Host Grotesk/i);
    assert.match(css, /JetBrains Mono/i);
    assert.match(css, /Newsreader/i);
    assert.match(css, /html\[data-theme=["']dark["']\]/i);
  });

  await check('F2', 'All canonical HTML pages load /css/tokens.css before page stylesheets', async () => {
    for (const p of ['/', '/dashboard', '/dashboard/reading/', '/auth', '/privacy', '/terms']) {
      const html = await (await fetch(`${baseUrl}${p}`)).text();
      const tokIdx = html.indexOf('/css/tokens.css');
      assert.ok(tokIdx !== -1, `${p} must load /css/tokens.css`);
      const otherCss = [...html.matchAll(/href=["'](\/css\/[^"']+)["']/gi)]
        .map((m) => ({ href: m[1], idx: m.index }))
        .filter((x) => x.href !== '/css/tokens.css');
      for (const o of otherCss) {
        assert.ok(tokIdx < o.idx, `${p}: /css/tokens.css must precede ${o.href}`);
      }
    }
  });

  await check('F2', 'Pages include Quiet Luxury theme-color #F7F4EE and rr-theme dark-only bootstrap', async () => {
    for (const p of ['/', '/dashboard', '/dashboard/reading/', '/auth']) {
      const html = await (await fetch(`${baseUrl}${p}`)).text();
      assert.match(html, /<meta\s+[^>]*name=["']theme-color["'][^>]*content=["']#f7f4ee["']/i, `${p} missing #F7F4EE theme-color`);
      assert.match(html, /rr-theme/, `${p} missing rr-theme bootstrap`);
    }
  });

  await check('F2', 'Zero-violet keyword scan across all .css, .html, .js, .mjs (excluding tests/)', async () => {
    const files = walkFiles(root, { excludeDirs: new Set(['tests', 'node_modules', '.git', '.taste-skill']) }).filter((f) =>
      ['.css', '.html', '.js', '.mjs'].includes(extname(f).toLowerCase())
    );
    const forbidden = /\b(violet|lavender|purple|indigo|magenta|fuchsia|orchid|amethyst|plum|mauve|lilac)\b/gi;
    const hits = [];
    for (const f of files) {
      const content = readFileSync(f, 'utf8');
      const m = content.match(forbidden);
      if (m) hits.push(`${relative(root, f)}: ${[...new Set(m)].join(', ')}`);
    }
    assert.deepEqual(hits, [], `Found forbidden violet/purple keywords: ${hits.join(' | ')}`);
  });

  await check('F2', 'Zero-violet HSL color literal scan across all .css, .html, .js, .mjs (excluding tests/)', async () => {
    const files = walkFiles(root, { excludeDirs: new Set(['tests', 'node_modules', '.git', '.taste-skill']) }).filter((f) =>
      ['.css', '.html', '.js', '.mjs'].includes(extname(f).toLowerCase())
    );
    const hits = [];
    for (const f of files) {
      const content = readFileSync(f, 'utf8');
      for (const lit of extractColorLiterals(content)) {
        if (isVioletColorString(lit)) {
          hits.push(`${relative(root, f)}: ${lit}`);
        }
      }
    }
    assert.deepEqual(hits, [], `Found violet-hue color literals: ${hits.join(' | ')}`);
  });

  await check('F2', 'css/pages.css exists and uses Quiet Luxury tokens', async () => {
    const p = join(root, 'css', 'pages.css');
    assert.ok(existsSync(p), 'css/pages.css must exist');
    const css = readFileSync(p, 'utf8');
    assert.match(css, /var\(--(?:bg|ink|accent)\b[,)]/);
  });

  await check('F2', 'css/auth.css exists and uses Quiet Luxury tokens', async () => {
    const p = join(root, 'css', 'auth.css');
    assert.ok(existsSync(p), 'css/auth.css must exist');
    const css = readFileSync(p, 'utf8');
    assert.match(css, /var\(--(?:bg|ink|accent)\b[,)]/);
  });

  await check('F2', 'css/landing.css and css/dashboard.css exist and use Quiet Luxury tokens', async () => {
    for (const file of ['landing.css', 'dashboard.css']) {
      const p = join(root, 'css', file);
      assert.ok(existsSync(p), `css/${file} must exist`);
      const css = readFileSync(p, 'utf8');
      assert.match(css, /var\(--(?:bg|ink|accent)\b[,)]/);
    }
  });

  await check('F2', 'css/app.css uses Quiet Luxury tokens instead of legacy #0a0d14/:root dark-blue', async () => {
    const p = join(root, 'css', 'app.css');
    assert.ok(existsSync(p), 'css/app.css must exist');
    const css = readFileSync(p, 'utf8');
    assert.doesNotMatch(css, /#0a0d14|#5ab9fc/i, 'css/app.css must not retain legacy #0a0d14/#5ab9fc colors');
  });

  // ---- F5, F6, F7, F8: Zero-dep, Syntax, Auth & DB Contracts -------------
  await check('F8', 'package.json has zero dependencies and no node_modules directory in project root', async () => {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    assert.equal(pkg.type, 'module');
    assert.equal(Object.keys(pkg.dependencies || {}).length, 0, 'dependencies must be empty');
    assert.equal(Object.keys(pkg.devDependencies || {}).length, 0, 'devDependencies must be empty');
    assert.equal(Object.keys(pkg.optionalDependencies || {}).length, 0, 'optionalDependencies must be empty');
    assert.equal(existsSync(join(root, 'node_modules')), false, 'node_modules must not exist in project root');
  });

  await check('F8', 'All project .js and .mjs files pass node --check syntax validation', async () => {
    const targets = walkFiles(root, { excludeDirs: new Set(['node_modules', '.git', '.taste-skill']) }).filter((f) =>
      ['.js', '.mjs'].includes(extname(f).toLowerCase())
    );
    assert.ok(targets.length > 0, 'Expected .js/.mjs files to check');
    for (const file of targets) {
      execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
    }
  });

  await check('F5', 'js/auth.js declares all required core, OAuth, recovery, profile, and sync exports', async () => {
    const p = join(root, 'js', 'auth.js');
    assert.ok(existsSync(p), 'js/auth.js must exist');
    const src = readFileSync(p, 'utf8');
    const required = [
      'initAuth',
      'signUp',
      'signIn',
      'signOut',
      'refreshSession',
      'getConfigStatus',
      'getAuthSettings',
      'resetPasswordForEmail',
      'updateProfile',
      'updatePassword',
      'signInWithOAuth',
      'handleAuthCallback',
      'ensureValidSession',
      'cloudPushLocalGuestData',
      'syncNow',
      'getSyncStatus',
      'onSyncChange',
    ];
    for (const sym of required) {
      assert.match(src, new RegExp(`export\\s+(?:async\\s+)?(?:function|const)\\s+${sym}\\b`), `js/auth.js missing export ${sym}`);
    }
  });

  await check('F6', 'js/auth.js implements /auth/v1/settings and /auth/v1/authorize OAuth handling', async () => {
    const src = readFileSync(join(root, 'js', 'auth.js'), 'utf8');
    assert.match(src, /\/auth\/v1\/settings/);
    assert.match(src, /\/auth\/v1\/authorize/);
  });

  await check('F7', 'js/auth-ui.js exports openAuthModal, openAccountModal, and mountAuthPage', async () => {
    const p = join(root, 'js', 'auth-ui.js');
    assert.ok(existsSync(p), 'js/auth-ui.js must exist');
    const src = readFileSync(p, 'utf8');
    for (const sym of ['openAuthModal', 'openAccountModal', 'mountAuthPage']) {
      assert.match(src, new RegExp(`export\\s+(?:async\\s+)?(?:function|const)\\s+${sym}\\b`), `js/auth-ui.js missing export ${sym}`);
    }
  });

  await check('F8', 'js/db.js preserves reading-room v1 IndexedDB stores', async () => {
    const src = readFileSync(join(root, 'js', 'db.js'), 'utf8');
    assert.match(src, /reading-room/);
    for (const s of ['tests', 'attempts', 'vocab', 'marks', 'cache', 'mistakes', 'settings']) {
      assert.match(src, new RegExp(`\\b${s}\\b`), `js/db.js missing store ${s}`);
    }
  });

  // ---- F9, F10, F11: Landing, Dashboard, Reading Static Contracts --------
  await check('F9', 'Landing page / links to Sign In (/auth), Register (/auth), and Dashboard (/dashboard)', async () => {
    const html = await (await fetch(`${baseUrl}/`)).text();
    assert.match(html, /\/auth/i, 'Landing page must link to /auth');
    assert.match(html, /\/dashboard/i, 'Landing page must link to /dashboard');
  });

  await check('F10', 'Dashboard /dashboard includes active Reading entry (/dashboard/reading/) and Listening, Writing, Speaking', async () => {
    const html = await (await fetch(`${baseUrl}/dashboard`)).text();
    const dashJsPath = join(root, 'js', 'dashboard.js');
    const combined = html + (existsSync(dashJsPath) ? '\n' + readFileSync(dashJsPath, 'utf8') : '');
    assert.match(combined, /\/dashboard\/reading\//, 'Dashboard must link to /dashboard/reading/');
    for (const mod of ['Reading', 'Listening', 'Writing', 'Speaking']) {
      assert.match(combined, new RegExp(`\\b${mod}\\b`, 'i'), `Dashboard missing ${mod} module`);
    }
  });

  await check('F11', '/dashboard/reading/ mounts #exam-root and loads /js/app.js via root-absolute path', async () => {
    const html = await (await fetch(`${baseUrl}/dashboard/reading/`)).text();
    assert.match(html, /id=["']exam-root["']/);
    assert.match(html, /src=["']\/js\/app\.js/i);
  });

  await check('F11', 'Reading workspace preserves 7 tabs and ← Dashboard navigation', async () => {
    const appPath = join(root, 'js', 'app.js');
    assert.ok(existsSync(appPath), 'js/app.js must exist');
    const appJs = readFileSync(appPath, 'utf8');
    const readingHtml = await (await fetch(`${baseUrl}/dashboard/reading/`)).text();
    const combined = readingHtml + '\n' + appJs;
    for (const tab of ['Overview', 'Library', 'Import HTML', 'Vocabulary', 'Drills & Mistakes', 'Analytics', 'AI & Settings']) {
      assert.ok(combined.includes(tab), `Reading workspace missing tab "${tab}"`);
    }
    assert.match(combined, /\/dashboard(?=["'\s<])/, 'Reading workspace must include link back to /dashboard');
  });

  await check('F11', 'js/sample.js preserves sample_vertical_forests sample passage', async () => {
    const samplePath = join(root, 'js', 'sample.js');
    assert.ok(existsSync(samplePath) || selfTest, 'js/sample.js must exist');
    if (existsSync(samplePath)) {
      const src = readFileSync(samplePath, 'utf8');
      assert.match(src, /sample_vertical_forests/);
    }
  });

  await check('F11', 'js/app.js band chart SVG does not hardcode legacy #5ab9fc or #0a0d14', async () => {
    const appJs = readFileSync(join(root, 'js', 'app.js'), 'utf8');
    assert.doesNotMatch(appJs, /#5ab9fc|#0a0d14/i, 'js/app.js must not retain legacy #5ab9fc or #0a0d14 colors');
  });

  return { tier: 1, name: 'Tier 1 — Routing, Static, Tokens & SEO', results };
}
