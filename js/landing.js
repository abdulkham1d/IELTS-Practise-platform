// Reading Room — Production Landing Page Interaction Module

const HERO_WORDS = {
  cantilevered: {
    word: 'cantilevered',
    ipa: '/ˌkæntɪˈliːvərd/',
    cefr: 'C1',
    def: 'Projecting horizontally from a wall or column with support only at one end.',
    syn: 'IELTS synonyms: overhanging, projecting',
  },
  acoustic: {
    word: 'acoustic',
    ipa: '/əˈkuːstɪk/',
    cefr: 'B2',
    def: 'Relating to sound absorption and the reduction of street traffic noise.',
    syn: 'IELTS synonyms: soundproofing, noise-damping',
  },
};

function initHeroEntrance() {
  const root = document.documentElement;
  if (!root.classList.contains('m-enter')) return;
  const finish = () => root.classList.add('m-enter-done');
  requestAnimationFrame(() => requestAnimationFrame(finish));
  setTimeout(finish, 700);
}

function initThemeToggle() {
  const btn = document.getElementById('theme-toggle');
  const meta = document.querySelector('meta[name="theme-color"]');

  const sync = () => {
    const isDark = document.documentElement.dataset.theme === 'dark';
    if (meta) meta.setAttribute('content', isDark ? '#181715' : '#F7F4EE');
    if (!btn) return;
    btn.setAttribute('aria-pressed', isDark ? 'true' : 'false');
    btn.textContent = isDark ? 'Light mode' : 'Dark mode';
    btn.setAttribute('aria-label', isDark ? 'Switch to light theme' : 'Switch to dark theme');
  };

  sync();

  const syncDrawerTheme = () => {
    const drawerTheme = document.querySelector('#nav-drawer .nav__drawer-btn');
    if (!drawerTheme) return;
    const isDark = document.documentElement.dataset.theme === 'dark';
    drawerTheme.setAttribute('aria-pressed', isDark ? 'true' : 'false');
    drawerTheme.textContent = isDark ? 'Light mode' : 'Dark mode';
  };

  if (btn) {
    btn.addEventListener('click', () => {
      const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      if (next === 'dark') document.documentElement.dataset.theme = 'dark';
      else delete document.documentElement.dataset.theme;
      try {
        localStorage.setItem('rr-theme', next);
      } catch (e) {
        // Ignore storage write errors in restricted browsing contexts
      }
      sync();
      syncDrawerTheme();
    });
  }
}

function initMobileDrawer() {
  const nav = document.querySelector('header.nav');
  const toggle = nav?.querySelector('.nav__toggle');
  const drawer = document.getElementById('nav-drawer');
  if (!nav || !toggle || !drawer) return;

  const ensureExtra = () => {
    if (drawer.querySelector('.nav__drawer-extra')) return;
    const extra = document.createElement('div');
    extra.className = 'nav__drawer-extra';
    const links = [
      ['/auth?mode=signin', 'Sign in'],
      ['/auth?mode=register', 'Create account'],
      ['/dashboard', 'Open Dashboard'],
      ['/privacy', 'Privacy Policy'],
      ['/terms', 'Terms of Service'],
    ];
    for (const [href, label] of links) {
      const a = document.createElement('a');
      a.className = 'nav__link';
      a.href = href;
      a.textContent = label;
      extra.appendChild(a);
    }
    const themeBtn = document.createElement('button');
    themeBtn.type = 'button';
    themeBtn.className = 'nav__drawer-btn';
    const syncThemeLabel = () => {
      const isDark = document.documentElement.dataset.theme === 'dark';
      themeBtn.setAttribute('aria-pressed', isDark ? 'true' : 'false');
      themeBtn.textContent = isDark ? 'Light mode' : 'Dark mode';
    };
    syncThemeLabel();
    themeBtn.addEventListener('click', () => {
      const mainThemeBtn = document.getElementById('theme-toggle');
      if (mainThemeBtn) mainThemeBtn.click();
      syncThemeLabel();
    });
    extra.appendChild(themeBtn);
    drawer.appendChild(extra);
  };

  const removeExtra = () => {
    drawer.querySelector('.nav__drawer-extra')?.remove();
  };

  const close = ({ restoreFocus = false } = {}) => {
    nav.classList.remove('is-open');
    document.body.classList.remove('nav-locked');
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-label', 'Open navigation menu');
    removeExtra();
    if (restoreFocus) toggle.focus();
  };

  const open = () => {
    ensureExtra();
    nav.classList.add('is-open');
    document.body.classList.add('nav-locked');
    toggle.setAttribute('aria-expanded', 'true');
    toggle.setAttribute('aria-label', 'Close navigation menu');
  };

  toggle.addEventListener('click', () => {
    if (nav.classList.contains('is-open')) close();
    else open();
  });

  drawer.addEventListener('click', (e) => {
    const link = e.target.closest('a[href]');
    if (link && nav.classList.contains('is-open')) close();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && nav.classList.contains('is-open')) {
      close({ restoreFocus: true });
    }
  });

  window.addEventListener('resize', () => {
    if (window.innerWidth >= 1024 && nav.classList.contains('is-open')) {
      close();
    }
  });
}

function initHeroWordPopover() {
  const buttons = [...document.querySelectorAll('[data-hero-word]')];
  const wordEl = document.getElementById('hero-pop-word');
  const ipaEl = document.getElementById('hero-pop-ipa');
  const cefrEl = document.getElementById('hero-pop-cefr');
  const defEl = document.getElementById('hero-pop-def');
  const synEl = document.getElementById('hero-pop-syn');
  if (!buttons.length || !wordEl || !ipaEl || !cefrEl || !defEl || !synEl) return;

  const selectWord = (key) => {
    const entry = HERO_WORDS[key];
    if (!entry) return;
    wordEl.textContent = entry.word;
    ipaEl.textContent = entry.ipa;
    cefrEl.textContent = entry.cefr;
    defEl.textContent = entry.def;
    synEl.textContent = entry.syn;
    for (const btn of buttons) {
      const active = btn.dataset.heroWord === key;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  };

  for (const btn of buttons) {
    btn.addEventListener('click', () => selectWord(btn.dataset.heroWord));
  }
}

function initModesTabs() {
  const tablist = document.querySelector('#modes [role="tablist"]');
  if (!tablist) return;
  const tabs = [...tablist.querySelectorAll('[role="tab"]')];
  const indicator = tablist.querySelector('.m-tab-ind');
  if (!tabs.length) return;

  const placeIndicator = (activeTab, jump = false) => {
    if (!indicator || !activeTab) return;
    const prev = indicator.getBoundingClientRect();
    const next = activeTab.getBoundingClientRect();
    const base = tablist.getBoundingClientRect();
    const x = next.left - base.left;
    const y = next.top - base.top;

    if (jump || !prev.width) {
      indicator.classList.add('is-jump');
      indicator.style.setProperty('--w', `${next.width}px`);
      indicator.style.setProperty('--h', `${next.height}px`);
      indicator.style.setProperty('--x', `${x}px`);
      indicator.style.setProperty('--y', `${y}px`);
      indicator.style.setProperty('--sx', '1');
      indicator.style.setProperty('--sy', '1');
      void indicator.offsetWidth;
      indicator.classList.remove('is-jump');
      return;
    }

    const sx = prev.width / Math.max(1, next.width);
    const sy = prev.height / Math.max(1, next.height);
    indicator.classList.add('is-jump');
    indicator.style.setProperty('--w', `${next.width}px`);
    indicator.style.setProperty('--h', `${next.height}px`);
    indicator.style.setProperty('--x', `${prev.left - base.left}px`);
    indicator.style.setProperty('--y', `${prev.top - base.top}px`);
    indicator.style.setProperty('--sx', `${sx}`);
    indicator.style.setProperty('--sy', `${sy}`);
    void indicator.offsetWidth;
    indicator.classList.remove('is-jump');
    indicator.style.setProperty('--x', `${x}px`);
    indicator.style.setProperty('--y', `${y}px`);
    indicator.style.setProperty('--sx', '1');
    indicator.style.setProperty('--sy', '1');
  };

  const activate = (nextTab, { focus = false, jump = false } = {}) => {
    for (const tab of tabs) {
      const selected = tab === nextTab;
      tab.setAttribute('aria-selected', selected ? 'true' : 'false');
      tab.tabIndex = selected ? 0 : -1;
      const ids = (tab.getAttribute('aria-controls') || '').split(/\s+/).filter(Boolean);
      for (const id of ids) {
        const panel = document.getElementById(id);
        if (panel) panel.hidden = !selected;
      }
    }
    placeIndicator(nextTab, jump);
    if (focus) nextTab.focus();
  };

  tablist.addEventListener('click', (e) => {
    const tab = e.target.closest('[role="tab"]');
    if (tab) activate(tab);
  });

  tablist.addEventListener('keydown', (e) => {
    const idx = tabs.indexOf(document.activeElement);
    if (idx === -1) return;
    let nextIdx = -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') nextIdx = (idx + 1) % tabs.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') nextIdx = (idx - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = tabs.length - 1;
    if (nextIdx >= 0) {
      e.preventDefault();
      activate(tabs[nextIdx], { focus: true });
    }
  });

  const initial = tabs.find((t) => t.getAttribute('aria-selected') === 'true') || tabs[0];
  activate(initial, { jump: true });

  window.addEventListener('resize', () => {
    const current = tabs.find((t) => t.getAttribute('aria-selected') === 'true') || tabs[0];
    placeIndicator(current, true);
  });
}

initHeroEntrance();
initThemeToggle();
initMobileDrawer();
initHeroWordPopover();
initModesTabs();

document.documentElement.dataset.ready = '1';
