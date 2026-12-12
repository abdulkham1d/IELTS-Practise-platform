// Reading Room: main application shell & views.
import { db, getSettings, setSetting, exportAll, importAll, PROVIDER_DEFAULTS } from './db.js';
import { $, h, toast, modal, fmtDate, fmtTime, dayKey } from './util.js';
import { fmtBand } from './band.js';
import { parseReadingHTML, parseWithAIFallback } from './parser.js';
import { createSampleTest } from './sample.js';
import { ExamSession } from './exam.js';
import { TYPE_LABELS } from './review.js';
import { getAllVocab, deleteWordCard, getDueCards, exportVocabTSV, exportVocabCSV } from './vocab.js';
import { renderTFNGTrainer, renderScanningDrill, renderMistakeJournal, renderVocabTrainer } from './drills.js';
import { speak, callProvider, getActiveProviderLabel, getConfiguredProviders } from './ai.js';
import { initAuth, isCloudEnabled, getUser, getDisplayName, handleAuthCallback, syncNow, cloudPullAll, onAuthChange } from './auth.js';
import { openAuthModal, openAccountModal } from './auth-ui.js';

let currentRoute = 'dashboard';
let activeSession = null;
let cleanupView = null;
let sidebarControls = null;

const NAV_ITEMS = [
  { id: 'dashboard', label: 'Overview' },
  { id: 'library', label: 'Library' },
  { id: 'import', label: 'Import HTML' },
  { id: 'vocab', label: 'Vocabulary' },
  { id: 'drills', label: 'Drills & Mistakes' },
  { id: 'analytics', label: 'Analytics' },
  { id: 'settings', label: 'AI & Settings' },
];

export async function boot() {
  await initTheme();
  initSidebar();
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
    toast(cb.error, 'err', 4500);
  }

  onAuthChange(() => updateAuthButton());
  renderTopNav();
  updateAuthButton();
  await updateHeaderAIStatus();
  await navigate('dashboard');

  if (isCloudEnabled()) {
    if (getUser()) {
      syncNow(db).then(({ pushed, pulled }) => {
        if ((pushed > 0 || pulled > 0) && (currentRoute === 'dashboard' || currentRoute === 'library')) {
          navigate(currentRoute);
        }
      }).catch(() => {});
    } else {
      cloudPullAll(db.putLocal).then(({ pulled }) => {
        if (pulled > 0 && (currentRoute === 'dashboard' || currentRoute === 'library')) navigate(currentRoute);
      }).catch(() => {});
    }
  }
}

function updateAuthButton() {
  const btn = $('#auth-btn');
  if (!btn) return;
  const user = getUser();
  if (user) {
    btn.textContent = getDisplayName();
    btn.className = 'btn btn--secondary btn--sm auth-btn is-signed-in';
    btn.setAttribute('aria-label', 'Open account settings');
    btn.onclick = () => openAccountModal({
      onSignOut: () => {
        updateAuthButton();
        navigate('dashboard');
      },
      onSyncComplete: () => navigate(currentRoute),
    });
  } else {
    btn.textContent = isCloudEnabled() ? 'Sign in' : 'Accounts';
    btn.className = 'btn btn--secondary btn--sm auth-btn';
    btn.setAttribute('aria-label', 'Sign in or create an account');
    btn.onclick = () => openAuthModal({
      mode: 'signin',
      redirectTo: '/dashboard/reading/',
      onAuthenticated: () => {
        updateAuthButton();
        navigate(currentRoute);
      },
    });
  }
}

async function initTheme() {
  let saved = null;
  try { saved = localStorage.getItem('rr-theme'); } catch {}
  if (saved !== 'dark' && saved !== 'light') {
    const row = await db.get('settings', 'appTheme').catch(() => null);
    saved = row?.value === 'dark' ? 'dark' : 'light';
  }
  applyAppTheme(saved, false);
  const btn = $('#theme-toggle');
  if (btn) {
    btn.onclick = () => {
      const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      applyAppTheme(next, true);
    };
  }
}

function applyAppTheme(theme, persist = true) {
  const isDark = theme === 'dark';
  if (isDark) document.documentElement.dataset.theme = 'dark';
  else delete document.documentElement.dataset.theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', isDark ? '#181715' : '#F7F4EE');
  const btn = $('#theme-toggle');
  if (btn) {
    btn.textContent = isDark ? 'Light mode' : 'Dark mode';
    btn.setAttribute('aria-pressed', isDark ? 'true' : 'false');
    btn.setAttribute('aria-label', isDark ? 'Switch to light theme' : 'Switch to dark theme');
  }
  document.querySelectorAll('[data-theme-opt]').forEach((el) => {
    el.classList.toggle('is-active', el.dataset.themeOpt === (isDark ? 'dark' : 'light'));
  });
  if (persist) {
    try { localStorage.setItem('rr-theme', theme); } catch {}
    setSetting('appTheme', theme).catch(() => {});
  }
}

function initSidebar() {
  const bodyEl = document.querySelector('.app-body');
  const sidebar = $('#section-sidebar');
  const toggleBtn = $('#sidebar-toggle');
  const backdrop = $('#sidebar-backdrop');
  if (!bodyEl || !sidebar || !toggleBtn) return;

  const mq = window.matchMedia('(max-width: 960px)');
  let desktopCollapsed = false;
  let mobileOpen = false;

  const sync = () => {
    const isMobile = mq.matches;
    if (isMobile) {
      bodyEl.classList.remove('is-sidebar-collapsed');
      sidebar.dataset.collapsed = mobileOpen ? 'false' : 'true';
      sidebar.dataset.open = mobileOpen ? 'true' : 'false';
      sidebar.setAttribute('aria-hidden', mobileOpen ? 'false' : 'true');
      toggleBtn.setAttribute('aria-expanded', mobileOpen ? 'true' : 'false');
      if (backdrop) backdrop.hidden = !mobileOpen;
    } else {
      mobileOpen = false;
      sidebar.dataset.open = 'false';
      sidebar.dataset.collapsed = desktopCollapsed ? 'true' : 'false';
      sidebar.setAttribute('aria-hidden', desktopCollapsed ? 'true' : 'false');
      bodyEl.classList.toggle('is-sidebar-collapsed', desktopCollapsed);
      toggleBtn.setAttribute('aria-expanded', desktopCollapsed ? 'false' : 'true');
      if (backdrop) backdrop.hidden = true;
    }
  };

  toggleBtn.addEventListener('click', () => {
    if (mq.matches) mobileOpen = !mobileOpen;
    else desktopCollapsed = !desktopCollapsed;
    sync();
  });

  if (backdrop) {
    backdrop.addEventListener('click', () => {
      if (mobileOpen) {
        mobileOpen = false;
        sync();
      }
    });
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && mq.matches && mobileOpen) {
      mobileOpen = false;
      sync();
      toggleBtn.focus();
    }
  });

  if (typeof mq.addEventListener === 'function') {
    mq.addEventListener('change', sync);
  }

  sidebarControls = {
    closeMobile: () => {
      if (mq.matches && mobileOpen) {
        mobileOpen = false;
        sync();
      }
    },
  };

  sync();
}

async function updateHeaderAIStatus() {
  const pill = $('#ai-status-pill');
  if (!pill) return;
  const { ready } = await getConfiguredProviders();
  if (ready.length) {
    pill.textContent = `AI: ${ready[0].label}${ready.length > 1 ? ` (+${ready.length - 1})` : ''}`;
    pill.className = 'ai-pill is-ready';
  } else {
    pill.textContent = 'Dictionary Mode · Add AI';
    pill.className = 'ai-pill';
  }
  pill.onclick = () => navigate('settings');
}

function renderTopNav() {
  const nav = $('#app-nav');
  if (!nav) return;
  nav.innerHTML = '';
  for (const item of NAV_ITEMS) {
    const isActive = currentRoute === item.id;
    nav.append(h('button', {
      type: 'button',
      class: `nav-link ${isActive ? 'is-active' : ''}`,
      'aria-current': isActive ? 'page' : null,
      dataset: { route: item.id },
      onclick: () => {
        sidebarControls?.closeMobile?.();
        navigate(item.id);
      },
    }, item.label));
  }
}

async function navigate(route, params = {}) {
  if (cleanupView) { try { cleanupView(); } catch {} cleanupView = null; }
  currentRoute = route;
  renderTopNav();
  await updateHeaderAIStatus();

  const shell = $('#app-shell');
  const room = $('#exam-root');
  if (activeSession) { activeSession.destroy(); activeSession = null; }
  shell.style.display = '';
  room.style.display = 'none';
  room.innerHTML = '';

  const main = $('#app-main');
  main.innerHTML = '';
  main.classList.remove('view-enter');
  void main.offsetWidth;
  main.classList.add('view-enter');

  if (route === 'dashboard') await viewDashboard(main);
  else if (route === 'library') await viewLibrary(main);
  else if (route === 'import') await viewImport(main, params);
  else if (route === 'vocab') await viewVocab(main);
  else if (route === 'drills') await viewDrills(main, params.tab || 'tfng');
  else if (route === 'analytics') await viewAnalytics(main);
  else if (route === 'settings') await viewSettings(main);
}

async function launchExam({ test, mode = 'strict', partOnly = null, attempt = null }) {
  if (cleanupView) { try { cleanupView(); } catch {} cleanupView = null; }
  $('#app-shell').style.display = 'none';
  const room = $('#exam-root');
  room.style.display = '';
  activeSession = new ExamSession(room, {
    test,
    mode,
    partOnly,
    attempt,
    onExit: () => navigate('dashboard'),
  });
  await activeSession.start();
}

async function loadSampleIntoLibrary(andOpen = false) {
  const sample = createSampleTest();
  await db.put('tests', sample);
  toast('Loaded Sample Academic Practice test', 'ok', 2500);
  if (andOpen) launchExam({ test: sample, mode: 'practice' });
  else navigate('library');
}

// =========================================================================
// 1. OVERVIEW / DASHBOARD
// =========================================================================
async function viewDashboard(root) {
  const [tests, attempts, vocab, mistakes, settings, aiInfo] = await Promise.all([
    db.all('tests'),
    db.all('attempts'),
    getAllVocab(),
    db.all('mistakes'),
    getSettings(),
    getConfiguredProviders(),
  ]);

  const finished = attempts.filter((a) => a.finishedAt && a.graded).sort((a, b) => b.finishedAt - a.finishedAt);
  const last5 = finished.slice(0, 5);
  const predictedBand = last5.length
    ? Math.round((last5.reduce((s, a) => s + a.graded.band, 0) / last5.length) * 2) / 2
    : null;

  const today = dayKey();
  const wordsToday = vocab.filter((v) => v.savedDay === today).length;
  const testMap = new Map(tests.map((t) => [t.id, t]));
  const passagesToday = finished
    .filter((a) => a.day === today)
    .reduce((s, a) => s + (a.partCount || (a.partOnly ? 1 : (testMap.get(a.testId)?.parts?.length || 1))), 0);

  const activeDays = new Set([...finished.map((a) => a.day), ...vocab.map((v) => v.savedDay)]);
  let streak = 0;
  for (let i = 0; i < 365; i++) {
    const d = dayKey(Date.now() - i * 86400000);
    if (activeDays.has(d)) streak++;
    else if (i > 0) break;
  }

  const dueCount = getDueCards(vocab).length;
  const openMistakes = mistakes.filter((m) => !m.resolved).length;

  const hero = h('section', { class: 'dash-hero' },
    h('div', { class: 'dash-hero__text' },
      h('p', { class: 'eyebrow' }, 'IELTS Reading Lab · Local & Private'),
      h('h1', { class: 'page-h1' }, 'Train for Band 8+ under real exam conditions.'),
      h('p', { class: 'lead' }, 'Import any IELTS HTML test. Double-click any word for original + exact-context English meanings powered by DeepSeek, Gemini, OpenRouter, Groq, OpenAI, or Ollama.'),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn btn--primary', onclick: () => navigate('import') }, 'Import HTML Test'),
        tests.length
          ? h('button', { class: 'btn btn--secondary', onclick: () => navigate('library') }, `Open Library (${tests.length})`)
          : h('button', { class: 'btn btn--secondary', onclick: () => loadSampleIntoLibrary(true) }, 'Try Sample Passage'),
        !aiInfo.ready.length
          ? h('button', { class: 'btn btn--secondary', onclick: () => navigate('settings') }, 'Connect DeepSeek / AI')
          : null,
      ),
    ),
    h('div', { class: 'dash-stats' },
      statCard('Predicted Band', predictedBand !== null ? fmtBand(predictedBand) : '—', last5.length ? `Avg of last ${last5.length} test(s)` : 'Complete a test to predict'),
      statCard('Daily Streak', `${streak}d`, `${wordsToday}/${settings.dailyWords} words · ${passagesToday}/${settings.dailyPassages} passages today`),
      statCard('Vocabulary Due', String(dueCount), `${vocab.length} saved total`, () => navigate('vocab')),
      statCard('Active Mistakes', String(openMistakes), 'Tracked in Mistake Journal', () => navigate('drills', { tab: 'mistakes' })),
    ),
  );

  const recentTests = [...tests].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 4);
  const testsSection = h('section', { class: 'panel' },
    h('div', { class: 'panel__head' },
      h('h2', {}, 'Ready to practice'),
      h('div', { class: 'btn-row' },
        !tests.some((t) => t.id === 'sample_vertical_forests')
          ? h('button', { class: 'link-btn', onclick: () => loadSampleIntoLibrary(false) }, '+ Load sample test')
          : null,
        h('button', { class: 'link-btn', onclick: () => navigate('library') }, 'View all tests →'),
      ),
    ),
    recentTests.length
      ? h('div', { class: 'card-grid' }, recentTests.map((t) => testSummaryCard(t)))
      : h('div', { class: 'empty-inline' },
          h('p', {}, 'No reading tests imported yet. Drop your Full CDI HTML files in the importer, or try the built-in sample passage right away.'),
          h('div', { class: 'btn-row' },
            h('button', { class: 'btn btn--primary btn--sm', onclick: () => navigate('import') }, 'Import HTML Test'),
            h('button', { class: 'btn btn--secondary btn--sm', onclick: () => loadSampleIntoLibrary(true) }, 'Try Sample Passage Now'),
          ),
        ),
  );

  const attSection = h('section', { class: 'panel' },
    h('div', { class: 'panel__head' },
      h('h2', {}, 'Recent attempts'),
      h('button', { class: 'link-btn', onclick: () => navigate('analytics') }, 'Full analytics →'),
    ),
    finished.length
      ? h('div', { class: 'rows' }, finished.slice(0, 6).map((a) =>
          h('div', { class: 'row-item' },
            h('div', {},
              h('strong', {}, a.testTitle),
              h('div', { class: 'muted small' }, `${fmtDate(a.finishedAt)} · ${a.mode === 'strict' ? 'Strict Exam' : 'Practice'}${a.partOnly ? ` (Part ${a.partOnly})` : ''}`),
            ),
            h('div', { class: 'row-item__right' },
              h('span', { class: 'mono' }, `${a.graded.raw}/${a.graded.total}`),
              h('span', { class: 'badge badge--accent' }, `Band ${fmtBand(a.graded.band)}`),
              h('button', {
                class: 'btn btn--secondary btn--sm',
                onclick: async () => {
                  const test = await db.get('tests', a.testId);
                  if (!test) { toast('Test was deleted from library', 'warn'); return; }
                  launchExam({ test, mode: 'review', partOnly: a.partOnly, attempt: a });
                },
              }, 'Review'),
            ),
          ),
        ))
      : h('p', { class: 'muted' }, 'No completed attempts yet.'),
  );

  const modulesSection = h('section', { class: 'panel' },
    h('div', { class: 'panel__head' },
      h('h2', {}, 'Reading Lab Shortcuts'),
      h('a', { class: 'link-btn', href: '/dashboard' }, 'All IELTS Modules →'),
    ),
    h('div', { class: 'mod-grid' },
      modCard('Library', `${tests.length} test(s)`, 'Launch Strict Exam or Practice mode on any saved passage.', true, () => navigate('library')),
      modCard('Vocabulary & SRS', `${dueCount} due`, 'Review saved words in context with spaced repetition.', true, () => navigate('vocab')),
      modCard('Drills & Mistakes', `${openMistakes} open`, 'Target TFNG / YNNG accuracy, 30s scanning, and mistakes.', true, () => navigate('drills')),
      modCard('Analytics', `${finished.length} logged`, 'Track band trend, question types, and passage pacing.', true, () => navigate('analytics')),
    ),
  );

  root.append(hero, testsSection, attSection, modulesSection);
}

function statCard(label, val, sub, onClick) {
  return h('div', { class: `stat-card ${onClick ? 'is-clickable' : ''}`, onclick: onClick },
    h('span', { class: 'stat-card__lbl' }, label),
    h('strong', { class: 'stat-card__val' }, val),
    h('span', { class: 'stat-card__sub' }, sub),
  );
}

function modCard(name, status, desc, active, onClick) {
  return h('button', { type: 'button', class: `mod-card ${active ? 'is-active' : ''}`, onclick: active ? onClick : null },
    h('div', { class: 'mod-card__top' },
      h('strong', {}, name),
      h('span', { class: `badge ${active ? 'badge--accent' : ''}` }, status),
    ),
    h('p', { class: 'muted small' }, desc),
  );
}

function testSummaryCard(t) {
  return h('div', { class: 'test-card' },
    h('div', { class: 'test-card__top' },
      h('span', { class: 'badge' }, t.kind === 'general' ? 'General' : 'Academic'),
      h('span', { class: 'badge' }, t.difficulty || 'Medium'),
      h('span', { class: 'mono small muted', style: 'margin-left:auto' }, `${t.totalQuestions} Qs`),
    ),
    h('h3', { class: 'test-card__title' }, t.title),
    h('p', { class: 'muted small' }, (t.parts || []).map((p) => `P${p.part}: ${p.title}`).join(' · ')),
    h('div', { class: 'test-card__actions' },
      h('button', { class: 'btn btn--primary btn--sm', onclick: () => launchExam({ test: t, mode: 'strict' }) }, 'Strict Exam'),
      h('button', { class: 'btn btn--secondary btn--sm', onclick: () => launchExam({ test: t, mode: 'practice' }) }, 'Practice'),
    ),
  );
}

// =========================================================================
// 2. LIBRARY
// =========================================================================
async function viewLibrary(root) {
  let query = '';
  let kindFilter = 'all';

  const draw = async () => {
    const tests = (await db.all('tests')).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const filtered = tests.filter((t) => {
      if (kindFilter !== 'all' && t.kind !== kindFilter) return false;
      if (query) {
        const hay = `${t.title} ${(t.parts || []).map((p) => p.title).join(' ')} ${(t.tags || []).join(' ')}`.toLowerCase();
        if (!hay.includes(query.toLowerCase())) return false;
      }
      return true;
    });

    listEl.innerHTML = '';
    if (!filtered.length) {
      listEl.append(h('div', { class: 'empty-card' },
        h('h3', {}, tests.length ? 'No matching tests' : 'Your Library is empty'),
        h('p', {}, tests.length ? 'Try another search term.' : 'Import your HTML IELTS reading files or load the built-in sample passage.'),
        h('div', { class: 'btn-row' },
          h('button', { class: 'btn btn--primary', onclick: () => navigate('import') }, 'Import HTML Test'),
          h('button', { class: 'btn btn--secondary', onclick: () => loadSampleIntoLibrary(false) }, 'Load Sample Test'),
        ),
      ));
      return;
    }

    for (const t of filtered) {
      const stars = h('div', { class: 'stars', title: 'Rate this test' }, [1, 2, 3, 4, 5].map((n) =>
        h('button', {
          class: `star ${(t.rating || 0) >= n ? 'is-on' : ''}`,
          onclick: async () => { t.rating = n; await db.put('tests', t); draw(); },
        }, '★'),
      ));

      listEl.append(
        h('div', { class: 'lib-card' },
          h('div', { class: 'lib-card__head' },
            h('div', {},
              h('div', { class: 'badge-row' },
                h('span', { class: 'badge badge--accent' }, t.kind === 'general' ? 'General' : 'Academic'),
                t.isPublic ? h('span', { class: 'badge badge--ok' }, t.ownerName ? `Public · ${t.ownerName}` : 'Public') : null,
                h('span', { class: 'badge' }, t.difficulty || 'Medium'),
                h('span', { class: 'badge' }, `${t.parts.length} Passage(s) · ${t.totalQuestions} Questions`),
                ...(t.tags || []).map((tg) => h('span', { class: 'badge' }, tg)),
              ),
              h('h3', { class: 'lib-card__title' }, t.title),
            ),
            stars,
          ),
          h('div', { class: 'lib-passages' }, t.parts.map((p) =>
            h('div', { class: 'lib-passage-pill' },
              h('span', {}, h('strong', {}, `Part ${p.part}: `), p.title),
              h('button', {
                class: 'link-btn small',
                onclick: () => launchExam({ test: t, mode: 'practice', partOnly: p.part }),
              }, 'Practice part →'),
            ),
          )),
          h('div', { class: 'lib-card__foot' },
            h('span', { class: 'muted small' }, `Added ${fmtDate(t.createdAt)} · ${t.sourceFile || 'HTML'}`),
            h('div', { class: 'btn-row' },
              h('button', { class: 'btn btn--primary btn--sm', onclick: () => launchExam({ test: t, mode: 'strict' }) }, 'Start Strict Exam'),
              h('button', { class: 'btn btn--secondary btn--sm', onclick: () => launchExam({ test: t, mode: 'practice' }) }, 'Practice Full Test'),
              h('button', {
                class: 'btn btn--secondary btn--sm',
                onclick: async () => {
                  const ok = await modal({
                    title: 'Delete test?',
                    body: `<p>Remove <strong>${t.title}</strong> from your library? Your saved vocabulary cards will stay.</p>`,
                    buttons: [{ label: 'Cancel', value: false }, { label: 'Delete', value: true, primary: true }],
                  });
                  if (ok) { await db.del('tests', t.id); toast('Test deleted'); draw(); }
                },
              }, 'Delete'),
            ),
          ),
        ),
      );
    }
  };

  const searchInp = h('input', {
    type: 'search', class: 'input', placeholder: 'Search by passage title or tag...',
    oninput: (e) => { query = e.target.value; draw(); },
  });
  const kindSel = h('select', { class: 'input input--auto', onchange: (e) => { kindFilter = e.target.value; draw(); } },
    h('option', { value: 'all' }, 'All types'),
    h('option', { value: 'academic' }, 'Academic'),
    h('option', { value: 'general' }, 'General Training'),
  );
  const listEl = h('div', { class: 'lib-list' });

  root.append(
    h('div', { class: 'view-head' },
      h('div', {}, h('h1', { class: 'page-h1' }, 'Reading Library'), h('p', { class: 'muted' }, 'Launch any test in Strict Exam mode (fullscreen, no AI) or Practice mode (full word context & heatmap).')),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn btn--secondary', onclick: () => loadSampleIntoLibrary(false) }, 'Load Sample Test'),
        h('button', { class: 'btn btn--primary', onclick: () => navigate('import') }, '+ Import HTML'),
      ),
    ),
    h('div', { class: 'toolbar' }, searchInp, kindSel),
    listEl,
  );
  await draw();
}

// =========================================================================
// 3. HTML IMPORT ENGINE + REVIEW SCREEN
// =========================================================================
async function viewImport(root) {
  let draft = null;
  let rawHtml = '';
  let fileName = '';

  const stage = h('div', { class: 'import-stage' });

  const handleFiles = async (files) => {
    const list = [...files].filter((f) => /\.html?$/i.test(f.name));
    if (!list.length) { toast('Please select an .html file', 'warn'); return; }

    if (list.length > 1) {
      let imported = 0;
      for (const f of list) {
        const text = await f.text();
        const parsed = parseReadingHTML(text, f.name);
        if (parsed.parts.length && parsed.totalQuestions > 0) {
          await db.put('tests', parsed);
          imported++;
        }
      }
      toast(`Batch imported ${imported} of ${list.length} HTML tests into your Library!`, 'ok', 4000);
      navigate('library');
      return;
    }

    const file = list[0];
    fileName = file.name;
    rawHtml = await file.text();
    draft = parseReadingHTML(rawHtml, fileName);
    renderReview();
  };

  const renderDropzone = () => {
    stage.innerHTML = '';
    const fileInput = h('input', {
      type: 'file', accept: '.html,.htm', multiple: true, style: 'display:none',
      onchange: (e) => handleFiles(e.target.files),
    });

    const drop = h('div', {
      class: 'dropzone',
      onclick: () => fileInput.click(),
      ondragover: (e) => { e.preventDefault(); drop.classList.add('is-over'); },
      ondragleave: () => drop.classList.remove('is-over'),
      ondrop: (e) => { e.preventDefault(); drop.classList.remove('is-over'); handleFiles(e.dataTransfer.files); },
    },
      h('div', { class: 'dropzone__icon' }, '↑'),
      h('h2', {}, 'Drop your IELTS HTML file(s) here'),
      h('p', { class: 'muted' }, 'Supports Full CDI HTML files (single file opens the Review Screen; multiple files batch-import straight to Library).'),
      h('button', { class: 'btn btn--primary', type: 'button' }, 'Choose HTML file(s)'),
      fileInput,
    );
    stage.append(drop);
  };

  const renderReview = () => {
    stage.innerHTML = '';
    const titleInp = h('input', { type: 'text', class: 'input', value: draft.title, oninput: (e) => { draft.title = e.target.value; } });
    const kindSel = h('select', { class: 'input input--auto', onchange: (e) => { draft.kind = e.target.value; } },
      h('option', { value: 'academic', selected: draft.kind === 'academic' }, 'Academic'),
      h('option', { value: 'general', selected: draft.kind === 'general' }, 'General Training'),
    );
    const diffSel = h('select', { class: 'input input--auto', onchange: (e) => { draft.difficulty = e.target.value; } },
      ['Easy', 'Medium', 'Hard'].map((d) => h('option', { value: d, selected: draft.difficulty === d }, d)),
    );
    const tagsInp = h('input', {
      type: 'text', class: 'input', placeholder: 'Topic tags (comma-separated, e.g. science, memory)',
      value: (draft.tags || []).join(', '),
      oninput: (e) => { draft.tags = e.target.value.split(',').map((s) => s.trim()).filter(Boolean); },
    });

    const missingAlert = draft.missingAnswers?.length
      ? h('div', { class: 'alert alert--warn' }, `Missing answer key for question(s): ${draft.missingAnswers.join(', ')}. You can fill them in below before saving.`)
      : h('div', { class: 'alert alert--ok' }, `Extracted ${draft.parts.length} passage(s) and ${draft.totalQuestions} questions with complete answer key. Branding & Telegram links stripped.`);

    const aiFallbackBtn = h('button', {
      class: 'btn btn--secondary btn--sm',
      onclick: async (e) => {
        const b = e.currentTarget;
        const label = await getActiveProviderLabel();
        b.disabled = true; b.textContent = `Parsing with ${label}...`;
        try {
          draft = await parseWithAIFallback(rawHtml, fileName);
          toast(`Re-parsed with ${label}`, 'ok');
          renderReview();
        } catch (err) {
          b.disabled = false; b.textContent = 'Re-parse with AI';
          toast(err.message === 'NO_KEY' ? 'Configure an AI provider in Settings first' : err.message, 'err');
        }
      },
    }, 'Re-parse with AI');

    const saveBtn = h('button', {
      class: 'btn btn--primary',
      onclick: async () => {
        if (!draft.parts.length) { toast('No passages found to save', 'err'); return; }
        await db.put('tests', draft);
        toast(`Saved "${draft.title}" to Library!`, 'ok', 3000);
        navigate('library');
      },
    }, 'Save to Library');

    const preview = h('div', { class: 'review-grid' });
    for (const part of draft.parts) {
      const qRows = [];
      for (const g of part.groups) {
        qRows.push(h('div', { class: 'rev-group-head' },
          h('strong', {}, g.heading),
          h('span', { class: 'badge' }, TYPE_LABELS[g.type] || g.type),
          g.wordLimit ? h('span', { class: 'badge badge--warn' }, g.wordLimit) : null,
        ));
        for (const q of g.questions) {
          const isMissing = !q.answers || !q.answers.length;
          const ansInp = h('input', {
            type: 'text',
            class: `input input--sm ${isMissing ? 'is-missing' : ''}`,
            value: (q.answers || []).join(' / '),
            placeholder: 'Correct answer...',
            oninput: (e) => {
              q.answers = e.target.value.split('/').map((s) => s.trim()).filter(Boolean);
              e.target.classList.toggle('is-missing', !q.answers.length);
            },
          });
          qRows.push(h('div', { class: 'rev-q-row' },
            h('span', { class: 'mono q-num' }, q.nums ? `${q.nums[0]}–${q.nums[q.nums.length - 1]}` : String(q.num)),
            h('span', { class: 'rev-q-text' }, q.text.slice(0, 140) + (q.text.length > 140 ? '…' : '')),
            ansInp,
          ));
        }
      }

      preview.append(
        h('div', { class: 'panel' },
          h('div', { class: 'panel__head' },
            h('h3', {}, `Part ${part.part}: ${part.title}`),
            h('span', { class: 'muted small' }, `${part.paragraphs.length} paragraphs · ${part.groups.length} groups`),
          ),
          h('p', { class: 'muted small', style: 'margin-bottom:14px' }, (part.paragraphs[0]?.text || '').slice(0, 220) + '…'),
          h('div', { class: 'rev-q-list' }, ...qRows),
        ),
      );
    }

    const publicChk = getUser()
      ? h('label', { class: 'check-row', style: 'margin-top:12px' },
          h('input', { type: 'checkbox', checked: !!draft.isPublic, onchange: (e) => { draft.isPublic = e.target.checked; } }),
          h('span', {}, 'Share with everyone in the Public Library'),
        )
      : null;

    stage.append(
      missingAlert,
      h('div', { class: 'panel' },
        h('div', { class: 'form-grid' },
          h('label', { class: 'field' }, h('span', {}, 'Test title'), titleInp),
          h('label', { class: 'field' }, h('span', {}, 'Module'), kindSel),
          h('label', { class: 'field' }, h('span', {}, 'Difficulty'), diffSel),
          h('label', { class: 'field' }, h('span', {}, 'Tags'), tagsInp),
        ),
        publicChk,
        h('div', { class: 'btn-row', style: 'margin-top:16px' },
          saveBtn,
          aiFallbackBtn,
          h('button', { class: 'btn btn--secondary btn--sm', onclick: renderDropzone }, 'Upload different file'),
        ),
      ),
      preview,
    );
  };

  root.append(
    h('div', { class: 'view-head' },
      h('div', {},
        h('h1', { class: 'page-h1' }, 'Import HTML Reading Test'),
        h('p', { class: 'muted' }, 'Upload a ready IELTS reading HTML file. The engine strips scripts & channel ads, extracts every passage, question and answer key, and rebuilds it cleanly.'),
      ),
    ),
    stage,
  );
  renderDropzone();
}

// =========================================================================
// 4. VOCABULARY LIBRARY + SRS
// =========================================================================
async function viewVocab(root) {
  let query = '';
  let topicFilter = 'all';
  let cefrFilter = 'all';
  let studying = false;
  const content = h('div');

  const draw = async () => {
    const cards = await getAllVocab();
    if (studying) {
      renderVocabTrainer(content, cards, () => { studying = false; draw(); });
      return;
    }

    const topics = [...new Set(cards.map((c) => c.topic).filter(Boolean))].sort();
    const dueCount = getDueCards(cards).length;

    content.innerHTML = '';
    const toolbar = h('div', { class: 'toolbar' },
      h('input', {
        type: 'search', class: 'input', placeholder: 'Search saved words, meanings or sentences...', value: query,
        oninput: (e) => { query = e.target.value; drawList(); },
      }),
      h('select', { class: 'input input--auto', onchange: (e) => { topicFilter = e.target.value; draw(); } },
        h('option', { value: 'all', selected: topicFilter === 'all' }, 'All topic packs'),
        ...topics.map((t) => h('option', { value: t, selected: topicFilter === t }, t)),
      ),
      h('select', { class: 'input input--auto', onchange: (e) => { cefrFilter = e.target.value; draw(); } },
        ['all', 'B1', 'B2', 'C1', 'C2'].map((l) => h('option', { value: l, selected: cefrFilter === l }, l === 'all' ? 'All CEFR' : l)),
      ),
      cards.length
        ? h('button', { class: 'btn btn--primary btn--sm', onclick: () => { studying = true; draw(); } },
            dueCount ? `Study Due (${dueCount})` : `Practice All (${cards.length})`)
        : null,
      cards.length
        ? h('button', { class: 'btn btn--secondary btn--sm', onclick: () => downloadText('ielts-vocab-anki.tsv', exportVocabTSV(cards)) }, 'Export Anki')
        : null,
      cards.length
        ? h('button', { class: 'btn btn--secondary btn--sm', onclick: () => downloadText('ielts-vocab.csv', exportVocabCSV(cards)) }, 'Export CSV')
        : null,
    );

    const grid = h('div', { class: 'vocab-grid' });
    const drawList = () => {
      const list = cards.filter((c) => {
        if (topicFilter !== 'all' && c.topic !== topicFilter) return false;
        if (cefrFilter !== 'all' && c.cefr !== cefrFilter) return false;
        if (query) {
          const hay = `${c.word} ${c.context} ${c.sentence} ${(c.synonyms || []).join(' ')}`.toLowerCase();
          if (!hay.includes(query.toLowerCase())) return false;
        }
        return true;
      });
      grid.innerHTML = '';
      if (!list.length) {
        grid.append(h('div', { class: 'empty-card' },
          h('h3', {}, cards.length ? 'No words match your filter' : 'No saved words yet'),
          h('p', {}, 'Open any reading test in Practice or Review mode, double-click any word you want to learn, and click "Save to Vocabulary".'),
        ));
        return;
      }

      for (const c of list) {
        grid.append(
          h('article', { class: 'vocab-card' },
            h('div', { class: 'vocab-card__top' },
              h('div', { class: 'pop-word-row' },
                h('h3', { class: 'vocab-card__word' }, c.word),
                h('button', { class: 'pop-icon-btn', onclick: () => speak(c.word), title: 'Pronounce' }, '🔊'),
              ),
              h('div', { class: 'badge-row' },
                c.pos ? h('span', { class: 'badge' }, c.pos) : null,
                c.cefr ? h('span', { class: 'badge badge--accent' }, c.cefr) : null,
                c.topic ? h('span', { class: 'badge' }, c.topic) : null,
              ),
            ),
            c.ipa ? h('div', { class: 'pop-ipa' }, c.ipa) : null,
            c.context ? h('p', { class: 'vocab-card__ctx' }, h('strong', {}, 'In context: '), c.context) : null,
            c.original?.length ? h('p', { class: 'muted small' }, h('strong', {}, 'Original: '), c.original.map((o) => o.meaning).join(' · ')) : null,
            c.sentence ? h('blockquote', { class: 'vocab-card__quote' }, `“${c.sentence}”`) : null,
            c.examples?.length
              ? h('details', { class: 'vocab-card__more' },
                  h('summary', {}, `Examples (${c.examples.length}), collocations & word family`),
                  h('ul', {}, c.examples.map((ex) => h('li', {}, ex))),
                  c.collocations?.length ? h('p', { class: 'small' }, h('strong', {}, 'Collocations: '), c.collocations.join(' · ')) : null,
                  c.family?.length ? h('p', { class: 'small' }, h('strong', {}, 'Word family: '), c.family.join(' · ')) : null,
                )
              : null,
            c.synonyms?.length ? h('div', { class: 'syn-row' }, c.synonyms.map((s) => h('span', { class: 'syn-chip' }, s))) : null,
            h('div', { class: 'vocab-card__foot' },
              h('span', { class: 'muted small' }, c.testTitle ? `${c.testTitle} · P${c.part}` : fmtDate(c.savedAt)),
              h('button', {
                class: 'link-btn small',
                onclick: async () => { await deleteWordCard(c.id); toast('Removed card'); draw(); },
              }, 'Remove'),
            ),
          ),
        );
      }
    };

    drawList();
    content.append(toolbar, grid);
  };

  root.append(
    h('div', { class: 'view-head' },
      h('div', {},
        h('h1', { class: 'page-h1' }, 'Vocabulary Library'),
        h('p', { class: 'muted' }, 'Words saved from your passages with original meaning, exact-context meaning, IELTS examples and spaced repetition.'),
      ),
    ),
    content,
  );
  await draw();
}

// =========================================================================
// 5. DRILLS & MISTAKE JOURNAL
// =========================================================================
async function viewDrills(root, initialTab = 'tfng') {
  let tab = initialTab;
  const stage = h('div');

  const draw = async () => {
    if (cleanupView) { try { cleanupView(); } catch {} cleanupView = null; }
    tabBar.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('is-active', b.dataset.tab === tab));
    stage.innerHTML = '';
    if (tab === 'tfng') await renderTFNGTrainer(stage);
    else if (tab === 'scan') cleanupView = await renderScanningDrill(stage);
    else if (tab === 'mistakes') {
      await renderMistakeJournal(stage, async (testId) => {
        const test = await db.get('tests', testId);
        if (test) launchExam({ test, mode: 'practice' });
      });
    }
  };

  const tabBar = h('div', { class: 'seg-bar' },
    [
      { id: 'tfng', label: 'TFNG / YNNG Trainer' },
      { id: 'scan', label: 'Skimming & Scanning (30s)' },
      { id: 'mistakes', label: 'Mistake Journal' },
    ].map((t) => h('button', {
      class: `seg-btn ${tab === t.id ? 'is-active' : ''}`,
      dataset: { tab: t.id },
      onclick: () => { tab = t.id; draw(); },
    }, t.label)),
  );

  root.append(
    h('div', { class: 'view-head' },
      h('div', {},
        h('h1', { class: 'page-h1' }, 'Focused Drills & Mistake Journal'),
        h('p', { class: 'muted' }, 'Target the hardest IELTS Reading skills using questions pulled straight from your imported library.'),
      ),
    ),
    tabBar,
    stage,
  );
  await draw();
}

// =========================================================================
// 6. ANALYTICS & BAND PREDICTOR
// =========================================================================
async function viewAnalytics(root) {
  const attempts = (await db.all('attempts'))
    .filter((a) => a.finishedAt && a.graded)
    .sort((a, b) => a.finishedAt - b.finishedAt);

  root.append(
    h('div', { class: 'view-head' },
      h('div', {},
        h('h1', { class: 'page-h1' }, 'Progress & Analytics'),
        h('p', { class: 'muted' }, 'Track your band trajectory, weakest question types, and where you spend time across Passages 1–3.'),
      ),
    ),
  );

  if (!attempts.length) {
    root.append(h('div', { class: 'empty-card' },
      h('h3', {}, 'No finished tests yet'),
      h('p', {}, 'Complete at least one reading test to unlock band trend charts, question-type accuracy, and time analytics.'),
    ));
    return;
  }

  const byType = {};
  const partTime = { 1: [], 2: [], 3: [] };
  for (const a of attempts) {
    for (const [k, v] of Object.entries(a.graded.byType || {})) {
      byType[k] = byType[k] || { correct: 0, total: 0 };
      byType[k].correct += v.correct;
      byType[k].total += v.total;
    }
    for (const p of [1, 2, 3]) {
      if (a.timePerPart?.[p]) partTime[p].push(a.timePerPart[p]);
    }
  }

  const chartSvg = buildBandChartSVG(attempts.slice(-12));
  const typeRows = Object.entries(byType)
    .map(([k, v]) => ({ key: k, label: TYPE_LABELS[k] || k, pct: Math.round((v.correct / Math.max(1, v.total)) * 100), ...v }))
    .sort((a, b) => a.pct - b.pct);

  const timeCards = [1, 2, 3].map((p) => {
    const arr = partTime[p];
    const avg = arr.length ? Math.round(arr.reduce((s, x) => s + x, 0) / arr.length) : 0;
    return statCard(`Passage ${p} Avg`, avg ? fmtTime(avg) : '—', p === 3 && avg > 22 * 60 ? 'Try keeping under 22:00' : `Target: ~${p === 1 ? '17' : p === 2 ? '20' : '23'}:00`);
  });

  root.append(
    h('section', { class: 'panel' },
      h('div', { class: 'panel__head' }, h('h2', {}, 'Band Score Trend'), h('span', { class: 'muted small' }, `Last ${Math.min(12, attempts.length)} test(s)`)),
      chartSvg,
    ),
    h('div', { class: 'two-col' },
      h('section', { class: 'panel' },
        h('div', { class: 'panel__head' }, h('h2', {}, 'Accuracy by Question Type'), h('span', { class: 'muted small' }, 'Weakest first')),
        h('div', { class: 'bar-list' }, typeRows.map((r) =>
          h('div', { class: 'bar-row' },
            h('div', { class: 'bar-row__top' },
              h('span', {}, r.label),
              h('span', { class: 'mono small' }, `${r.pct}% (${r.correct}/${r.total})`),
            ),
            h('div', { class: 'bar-track' }, h('div', { class: `bar-fill ${r.pct < 60 ? 'is-low' : r.pct >= 80 ? 'is-high' : ''}`, style: `width:${r.pct}%` })),
          ),
        )),
      ),
      h('section', { class: 'panel' },
        h('div', { class: 'panel__head' }, h('h2', {}, 'Time Spent per Passage'), h('span', { class: 'muted small' }, 'Ideal split: 17 / 20 / 23 min')),
        h('div', { class: 'time-grid' }, ...timeCards),
      ),
    ),
  );
}

function buildBandChartSVG(attempts) {
  const W = 720, H = 220, padL = 40, padR = 20, padT = 20, padB = 34;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const xAt = (i) => padL + (attempts.length === 1 ? innerW / 2 : (i / (attempts.length - 1)) * innerW);
  const yAt = (b) => padT + innerH - ((Math.max(3, Math.min(9, b)) - 3) / 6) * innerH;

  const gridLines = [4, 5, 6, 7, 8, 9].map((b) => {
    const y = yAt(b).toFixed(1);
    return `<line class="band-grid-line" x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke-dasharray="3 3"/>
            <text class="band-axis-label" x="${padL - 8}" y="${Number(y) + 4}" text-anchor="end" font-size="11">${b.toFixed(1)}</text>`;
  }).join('');

  const pts = attempts.map((a, i) => `${xAt(i).toFixed(1)},${yAt(a.graded.band).toFixed(1)}`).join(' ');
  const dots = attempts.map((a, i) => {
    const x = xAt(i).toFixed(1), y = yAt(a.graded.band).toFixed(1);
    return `<circle class="band-dot" cx="${x}" cy="${y}" r="4.5" stroke-width="2"><title>${fmtDate(a.finishedAt)}: Band ${fmtBand(a.graded.band)} (${a.graded.raw}/${a.graded.total})</title></circle>
            <text class="band-axis-label" x="${x}" y="${H - 10}" text-anchor="middle" font-size="10">#${i + 1}</text>`;
  }).join('');

  const wrap = h('div', { class: 'chart-wrap' });
  wrap.innerHTML = `<svg viewBox="0 0 ${W} ${H}" class="band-svg" role="img" aria-label="Band score trend chart">
    ${gridLines}
    ${attempts.length > 1 ? `<polyline class="band-line" fill="none" stroke-width="2.5" stroke-linejoin="round" points="${pts}"/>` : ''}
    ${dots}
  </svg>`;
  return wrap;
}

// =========================================================================
// 7. MULTI-AI PROVIDER HUB & SETTINGS
// =========================================================================
async function viewSettings(root) {
  const s = await getSettings();
  let selectedProvider = s.aiProvider || 'deepseek';

  const providerTabs = h('div', { class: 'provider-tabs' });
  const providerEditor = h('div', { class: 'provider-editor' });

  const fallbackChk = h('input', {
    type: 'checkbox',
    checked: s.aiFallback !== false,
    onchange: async (e) => {
      s.aiFallback = e.target.checked;
      await setSetting('aiFallback', s.aiFallback);
      toast(s.aiFallback ? 'Automatic fallback enabled' : 'Automatic fallback disabled', 'info', 1800);
    },
  });

  const saveProviders = async (silent = false) => {
    await setSetting('aiProvider', selectedProvider);
    await setSetting('providers', s.providers);
    await updateHeaderAIStatus();
    if (!silent) toast(`Saved ${PROVIDER_DEFAULTS[selectedProvider].label} as primary AI`, 'ok', 2200);
  };

  const drawProviderTabs = () => {
    providerTabs.innerHTML = '';
    for (const [pid, meta] of Object.entries(PROVIDER_DEFAULTS)) {
      const cfg = s.providers[pid] || {};
      const configured = pid === 'ollama' ? !!cfg.enabled : pid === 'custom' ? !!(cfg.baseUrl && cfg.model) : !!cfg.apiKey?.trim();
      providerTabs.append(
        h('button', {
          class: `prov-tab ${selectedProvider === pid ? 'is-selected' : ''} ${configured ? 'is-configured' : ''}`,
          onclick: () => { selectedProvider = pid; drawProviderTabs(); drawProviderEditor(); },
        },
          h('span', { class: 'prov-tab__dot' }),
          h('span', {}, meta.label),
          s.aiProvider === pid && configured ? h('span', { class: 'badge badge--accent' }, 'Primary') : null,
        ),
      );
    }
  };

  const drawProviderEditor = () => {
    const pid = selectedProvider;
    const meta = PROVIDER_DEFAULTS[pid];
    const cfg = s.providers[pid] || { apiKey: '', model: meta.model, baseUrl: meta.baseUrl || '' };
    s.providers[pid] = cfg;

    providerEditor.innerHTML = '';

    const keyInp = meta.needsKey || pid === 'custom'
      ? h('input', {
          type: 'password', class: 'input', value: cfg.apiKey || '', placeholder: meta.placeholder,
          oninput: (e) => { cfg.apiKey = e.target.value.trim(); },
        })
      : null;

    const modelInp = h('input', {
      type: 'text', class: 'input', value: cfg.model || meta.model || '', placeholder: meta.model || 'model-name',
      oninput: (e) => { cfg.model = e.target.value.trim(); },
    });

    const baseInp = pid === 'ollama' || pid === 'custom'
      ? h('input', {
          type: 'text', class: 'input', value: cfg.baseUrl || meta.baseUrl || '', placeholder: 'https://.../v1/chat/completions',
          oninput: (e) => { cfg.baseUrl = e.target.value.trim(); },
        })
      : null;

    const ollamaEnable = pid === 'ollama'
      ? h('label', { class: 'check-row' },
          h('input', { type: 'checkbox', checked: !!cfg.enabled, onchange: (e) => { cfg.enabled = e.target.checked; } }),
          h('span', {}, 'Enable local Ollama server'),
        )
      : null;

    const presets = meta.models?.length
      ? h('div', { class: 'preset-row' },
          h('span', { class: 'muted small' }, 'Quick models:'),
          ...meta.models.map((m) => h('button', {
            class: 'syn-chip is-btn',
            onclick: () => { cfg.model = m; modelInp.value = m; },
          }, m)),
        )
      : null;

    const testResult = h('div', { class: 'test-result' });
    const testBtn = h('button', {
      class: 'btn btn--secondary btn--sm',
      onclick: async () => {
        s.aiProvider = pid;
        await saveProviders(true);
        testBtn.disabled = true; testBtn.textContent = `Testing ${meta.label}...`;
        testResult.innerHTML = '';
        const t0 = performance.now();
        try {
          const { result, model } = await callProvider(pid, cfg, 'Return JSON: {"ok": true, "greeting": "Ready for IELTS"}');
          const ms = Math.round(performance.now() - t0);
          testResult.append(h('span', { class: 'status-ok' }, `✓ Connected to ${meta.label} (${model}) in ${ms}ms — ${result.greeting || 'OK'}`));
          drawProviderTabs();
        } catch (err) {
          testResult.append(h('span', { class: 'status-err' }, `✗ ${err.message}`));
        } finally {
          testBtn.disabled = false; testBtn.textContent = 'Test Connection';
        }
      },
    }, 'Test Connection');

    providerEditor.append(
      ...[
        h('div', { class: 'prov-head' },
          h('h3', {}, meta.label),
          h('span', { class: 'muted small' }, meta.hint),
        ),
        h('div', { class: 'form-grid' },
          keyInp ? h('label', { class: 'field' }, h('span', {}, 'API Key'), keyInp) : null,
          h('label', { class: 'field' }, h('span', {}, 'Model'), modelInp),
          baseInp ? h('label', { class: 'field' }, h('span', {}, 'Endpoint URL'), baseInp) : null,
        ),
        ollamaEnable,
        presets,
        h('div', { class: 'btn-row', style: 'margin-top:14px' },
          h('button', {
            class: 'btn btn--primary btn--sm',
            onclick: async () => { s.aiProvider = pid; await saveProviders(); drawProviderTabs(); },
          }, `Save & Use ${meta.label} as Primary`),
          testBtn,
        ),
        testResult,
      ].filter(Boolean),
    );
  };

  drawProviderTabs();
  drawProviderEditor();

  const violInp = h('input', { type: 'number', class: 'input input--auto', min: 1, max: 10, value: s.maxViolations || 3 });
  const wordsInp = h('input', { type: 'number', class: 'input input--auto', min: 1, max: 100, value: s.dailyWords || 10 });
  const passInp = h('input', { type: 'number', class: 'input input--auto', min: 1, max: 10, value: s.dailyPassages || 1 });

  const saveGoals = async () => {
    await setSetting('maxViolations', Number(violInp.value) || 3);
    await setSetting('dailyWords', Number(wordsInp.value) || 10);
    await setSetting('dailyPassages', Number(passInp.value) || 1);
    toast('Exam & study goals saved', 'ok');
  };

  const restoreInp = h('input', {
    type: 'file', accept: '.json', style: 'display:none',
    onchange: async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      try {
        await importAll(JSON.parse(await f.text()));
        toast('Backup restored!', 'ok');
      } catch { toast('Invalid backup file', 'err'); }
    },
  });

  root.append(
    h('div', { class: 'view-head' },
      h('div', {},
        h('h1', { class: 'page-h1' }, 'AI Provider Hub & Settings'),
        h('p', { class: 'muted' }, 'Connect DeepSeek, Gemini, OpenRouter, Groq, OpenAI, or local Ollama. Requests go through your local Node proxy (zero CORS issues) and every lookup is cached locally.'),
      ),
    ),
    h('section', { class: 'panel' },
      h('div', { class: 'panel__head' },
        h('h2', {}, 'AI Providers (English-only Context Engine)'),
        h('label', { class: 'check-row' }, fallbackChk, h('span', { class: 'small' }, 'Auto-fallback to next configured AI if one fails')),
      ),
      providerTabs,
      providerEditor,
    ),
    h('section', { class: 'panel' },
      h('h2', {}, 'Appearance'),
      h('p', { class: 'muted small', style: 'margin:6px 0 14px' }, 'Switch the app interface between Light (Quiet Luxury) and Dark mode. (Exam Room contrast can also be switched anytime with the ◐ button.)'),
      h('div', { class: 'seg-bar' },
        h('button', {
          type: 'button',
          class: `seg-btn ${document.documentElement.dataset.theme !== 'dark' ? 'is-active' : ''}`,
          dataset: { themeOpt: 'light' },
          onclick: () => applyAppTheme('light', true),
        }, 'Light Mode'),
        h('button', {
          type: 'button',
          class: `seg-btn ${document.documentElement.dataset.theme === 'dark' ? 'is-active' : ''}`,
          dataset: { themeOpt: 'dark' },
          onclick: () => applyAppTheme('dark', true),
        }, 'Dark Mode'),
      ),
    ),
    h('section', { class: 'panel' },
      h('h2', {}, 'Exam & Daily Study Goals'),
      h('div', { class: 'form-grid', style: 'margin-top:12px' },
        h('label', { class: 'field' }, h('span', {}, 'Strict Exam max warnings before auto-submit'), violInp),
        h('label', { class: 'field' }, h('span', {}, 'Daily saved words goal'), wordsInp),
        h('label', { class: 'field' }, h('span', {}, 'Daily passages goal'), passInp),
      ),
      h('div', { class: 'btn-row', style: 'margin-top:14px' },
        h('button', { class: 'btn btn--primary btn--sm', onclick: saveGoals }, 'Save Goals'),
      ),
    ),
    h('section', { class: 'panel' },
      h('h2', {}, 'Backup & Restore'),
      h('p', { class: 'muted small', style: 'margin:6px 0 14px' }, 'Export all your imported tests, attempts, vocabulary cards, and mistake journal as a single JSON file (API keys are never exported).'),
      h('div', { class: 'btn-row' },
        h('button', {
          class: 'btn btn--secondary btn--sm',
          onclick: async () => {
            const data = await exportAll();
            downloadText(`reading-room-backup-${dayKey()}.json`, JSON.stringify(data, null, 2));
          },
        }, 'Download Backup (.json)'),
        h('button', { class: 'btn btn--secondary btn--sm', onclick: () => restoreInp.click() }, 'Restore Backup'),
        restoreInp,
      ),
    ),
  );
}

function downloadText(filename, text) {
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

document.addEventListener('DOMContentLoaded', boot);
