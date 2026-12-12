// Reading Room — Shared Authentication, Recovery & Account Management UI.
// Used by /auth (mountAuthPage) and any workspace page via openAuthModal / openAccountModal.

import {
  initAuth,
  isCloudEnabled,
  getConfigStatus,
  getAuthSettings,
  getUser,
  getDisplayName,
  onAuthChange,
  signIn,
  signUp,
  signOut,
  resetPasswordForEmail,
  updateProfile,
  updatePassword,
  signInWithOAuth,
  handleAuthCallback,
  syncNow,
  getSyncStatus,
  onSyncChange,
} from './auth.js';
import { db } from './db.js';
import { h, toast } from './util.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
let stylePromise = null;
let activeModalClose = null;
let modalOpenSeq = 0;
let idCounter = 0;

function nextId(prefix) {
  idCounter += 1;
  return `${prefix}-${idCounter}`;
}

export function ensureAuthStyles() {
  if (stylePromise) return stylePromise;

  stylePromise = (async () => {
    const loads = [];

    const hasTokensLink = Boolean(document.querySelector('link[href^="/css/tokens.css"]'));
    const hasControlBorder = Boolean(
      getComputedStyle(document.documentElement).getPropertyValue('--control-border').trim(),
    );
    if (!hasTokensLink && !hasControlBorder) {
      const tokLink = document.createElement('link');
      tokLink.rel = 'stylesheet';
      tokLink.href = '/css/tokens.css';
      loads.push(
        new Promise((resolve) => {
          tokLink.addEventListener('load', resolve, { once: true });
          tokLink.addEventListener('error', resolve, { once: true });
          setTimeout(resolve, 500);
        }),
      );
      document.head.append(tokLink);
    }

    if (!document.querySelector('link[href^="/css/auth.css"]')) {
      const authLink = document.createElement('link');
      authLink.rel = 'stylesheet';
      authLink.href = '/css/auth.css';
      loads.push(
        new Promise((resolve) => {
          authLink.addEventListener('load', resolve, { once: true });
          authLink.addEventListener('error', resolve, { once: true });
          setTimeout(resolve, 500);
        }),
      );
      document.head.append(authLink);
    }

    if (loads.length) await Promise.all(loads);
  })();

  return stylePromise;
}

function sanitizeRedirect(raw, fallback = '/dashboard') {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (
    !trimmed ||
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\') ||
    /[\x00-\x1f]/.test(trimmed)
  ) {
    return fallback;
  }
  try {
    const u = new URL(trimmed, window.location.origin);
    if (
      u.origin !== window.location.origin ||
      !u.pathname.startsWith('/') ||
      u.pathname.startsWith('//') ||
      u.pathname.startsWith('/auth/callback')
    ) {
      return fallback;
    }
    return u.pathname + u.search + u.hash;
  } catch {
    return fallback;
  }
}

function googleIcon() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', '18');
  svg.setAttribute('height', '18');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('fill', 'currentColor');
  p.setAttribute(
    'd',
    'M21.35 11.1H12v3.2h5.35c-.25 1.45-1.5 4.25-5.35 4.25-3.22 0-5.85-2.67-5.85-5.95s2.63-5.95 5.85-5.95c1.84 0 3.07.78 3.77 1.45l2.57-2.48C16.69 4.08 14.55 3.1 12 3.1 7.03 3.1 3 7.13 3 12.1s4.03 9 9 9c5.19 0 8.64-3.65 8.64-8.79 0-.59-.06-1.04-.14-1.21Z',
  );
  svg.append(p);
  return svg;
}

function githubIcon() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', '18');
  svg.setAttribute('height', '18');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('fill', 'currentColor');
  p.setAttribute('fill-rule', 'evenodd');
  p.setAttribute('clip-rule', 'evenodd');
  p.setAttribute(
    'd',
    'M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z',
  );
  svg.append(p);
  return svg;
}

function createField({
  id,
  name,
  label,
  type = 'text',
  autocomplete = 'off',
  placeholder = '',
  hint = '',
  value = '',
}) {
  const inputId = id || nextId(`auth-${name}`);
  const errId = `${inputId}-err`;

  const input = h('input', {
    id: inputId,
    name,
    type,
    class: 'auth-input',
    autocomplete,
    placeholder,
    'aria-invalid': 'false',
  });
  if (value) input.value = value;

  const errorEl = h('p', {
    id: errId,
    class: 'auth-field-err',
    'aria-live': 'polite',
  });

  const clearError = () => {
    input.setAttribute('aria-invalid', 'false');
    input.removeAttribute('aria-describedby');
    errorEl.textContent = '';
  };

  const setError = (msg) => {
    if (!msg) {
      clearError();
      return;
    }
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', errId);
    errorEl.textContent = msg;
  };

  input.addEventListener('input', clearError);

  const labelRow = h(
    'div',
    { class: 'auth-label-row' },
    h('label', { class: 'auth-label', for: inputId }, label),
    hint ? h('span', { class: 'auth-hint' }, hint) : null,
  );

  const wrap = h('div', { class: 'auth-field' }, labelRow, input, errorEl);
  return { wrap, input, errorEl, setError, clearError };
}

function createBanner() {
  const textEl = h('p', { class: 'auth-banner__text' });
  const actionsEl = h('div', { class: 'auth-banner__actions', hidden: true });
  const el = h(
    'div',
    {
      class: 'auth-banner auth-banner--info',
      role: 'status',
      'aria-live': 'polite',
      hidden: true,
    },
    textEl,
    actionsEl,
  );

  const clear = () => {
    el.hidden = true;
    textEl.textContent = '';
    actionsEl.innerHTML = '';
    actionsEl.hidden = true;
  };

  const set = (kind, message, { actions = [], focus = false } = {}) => {
    if (!message) {
      clear();
      return;
    }
    el.className = `auth-banner auth-banner--${kind || 'info'}`;
    el.setAttribute('role', kind === 'err' ? 'alert' : 'status');
    el.setAttribute('aria-live', kind === 'err' ? 'assertive' : 'polite');
    textEl.textContent = message;
    actionsEl.innerHTML = '';

    if (actions.length > 0) {
      for (const act of actions) {
        if (act.href) {
          actionsEl.append(h('a', { class: 'auth-banner-action', href: act.href }, act.label));
        } else if (act.onClick) {
          actionsEl.append(
            h(
              'button',
              { type: 'button', class: 'auth-banner-action', onclick: act.onClick },
              act.label,
            ),
          );
        }
      }
      actionsEl.hidden = false;
    } else {
      actionsEl.hidden = true;
    }

    el.hidden = false;
    if (focus) {
      el.setAttribute('tabindex', '-1');
      el.focus({ preventScroll: true });
    }
  };

  return { el, set, clear };
}

async function withBusy(btn, busyLabel, fn) {
  const prevText = btn.textContent;
  btn.disabled = true;
  btn.setAttribute('aria-busy', 'true');
  if (busyLabel) btn.textContent = busyLabel;
  try {
    return await fn();
  } finally {
    if (btn.isConnected) {
      btn.disabled = false;
      btn.removeAttribute('aria-busy');
      btn.textContent = prevText;
    }
  }
}

function formatSyncTimestamp(ts) {
  if (!ts) return 'Not synced yet in this session';
  try {
    return `Last synced ${new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  } catch {
    return 'Synced recently';
  }
}

function syncBadgeMeta(status) {
  switch (status?.state) {
    case 'syncing':
      return { label: 'Syncing', cls: 'auth-sync-badge--syncing' };
    case 'synced':
      return { label: 'Synced', cls: 'auth-sync-badge--synced' };
    case 'offline':
      return { label: 'Offline', cls: 'auth-sync-badge--offline' };
    case 'error':
      return { label: 'Sync Error', cls: 'auth-sync-badge--error' };
    default:
      return { label: 'Idle', cls: 'auth-sync-badge--idle' };
  }
}

function createAuthController({
  initialMode = 'signin',
  redirectTo = '/dashboard',
  isModal = false,
  onClose = null,
  onAuthenticated = null,
  onSignOut = null,
  onSyncComplete = null,
  titleId = nextId('auth-heading'),
  initialBanner = null,
}) {
  const safeRedirect = sanitizeRedirect(redirectTo, '/dashboard');
  const root = h('div', { class: isModal ? 'auth-modal-body' : 'auth-card' });

  let currentMode = initialMode;
  let pendingBanner = initialBanner;
  let unsubSync = null;
  let unsubAuth = null;

  const cleanupViewListeners = () => {
    if (unsubSync) {
      unsubSync();
      unsubSync = null;
    }
    if (unsubAuth) {
      unsubAuth();
      unsubAuth = null;
    }
  };

  function getHeaderCopy(mode) {
    switch (mode) {
      case 'register':
        return {
          eyebrow: 'Create Account',
          title: 'Join Reading Room',
          subtitle: 'Sync your IELTS reading attempts, vocabulary deck, and highlights across devices.',
        };
      case 'forgot':
        return {
          eyebrow: 'Account Recovery',
          title: 'Reset your password',
          subtitle: 'Enter your account email and we will send you a password recovery link.',
        };
      case 'reset':
        return {
          eyebrow: 'Password Recovery',
          title: 'Set a new password',
          subtitle: 'Choose a strong password of at least 8 characters for your account.',
        };
      case 'account':
        return {
          eyebrow: 'Account & Cloud Sync',
          title: 'Profile & Settings',
          subtitle: 'Manage your display name, password, and local-to-cloud IndexedDB synchronization.',
        };
      default:
        return {
          eyebrow: 'Reading Room Account',
          title: 'Sign in to continue',
          subtitle: 'Access synced IELTS scores, vocabulary cards, and cloud-backed study progress.',
        };
    }
  }

  function applyConfigNotice(banner) {
    const cfg = getConfigStatus();
    if (cfg.offline) {
      banner.set(
        'warn',
        'Could not reach server configuration (/api/config). You can still continue studying locally in Guest Mode.',
        {
          actions: [
            isModal
              ? { label: 'Continue as Guest', onClick: () => onClose?.() }
              : { label: 'Continue to Dashboard (Guest)', href: safeRedirect },
          ],
        },
      );
      return true;
    }
    if (!isCloudEnabled()) {
      banner.set(
        'warn',
        'Cloud accounts are not configured on this deployment yet. Guest Mode preserves all study progress locally in IndexedDB.',
        {
          actions: [
            isModal
              ? { label: 'Continue as Guest', onClick: () => onClose?.() }
              : { label: 'Continue to Dashboard (Guest)', href: safeRedirect },
          ],
        },
      );
      return true;
    }
    return false;
  }

  function renderOAuthSection(banner) {
    const googleBtn = h(
      'button',
      { type: 'button', class: 'auth-oauth-btn' },
      googleIcon(),
      h('span', {}, 'Continue with Google'),
    );
    const githubBtn = h(
      'button',
      { type: 'button', class: 'auth-oauth-btn' },
      githubIcon(),
      h('span', {}, 'Continue with GitHub'),
    );

    const handleOAuth = async (provider, btn) => {
      banner.clear();
      if (!isCloudEnabled()) {
        banner.set(
          'err',
          'Cloud accounts are not configured on this server yet. Use Guest Mode to study locally.',
          { focus: true },
        );
        return;
      }
      const callbackUrl = `${window.location.origin}/auth/callback?next=${encodeURIComponent(safeRedirect)}`;
      await withBusy(btn, 'Connecting...', async () => {
        try {
          await signInWithOAuth(provider, callbackUrl);
        } catch (err) {
          banner.set('err', err.message || `Could not sign in with ${provider}.`, { focus: true });
        }
      });
    };

    googleBtn.addEventListener('click', () => handleOAuth('google', googleBtn));
    githubBtn.addEventListener('click', () => handleOAuth('github', githubBtn));

    // Warm auth settings cache in background when cloud is configured
    if (isCloudEnabled()) {
      getAuthSettings().catch(() => {});
    }

    return h(
      'div',
      {},
      h('div', { class: 'auth-oauth-grid' }, googleBtn, githubBtn),
      h('div', { class: 'auth-divider' }, 'or continue with email'),
    );
  }

  function renderHeader(copy) {
    const headingTag = isModal ? 'h2' : 'h1';
    const textWrap = h(
      'div',
      {},
      h('p', { class: 'auth-eyebrow' }, copy.eyebrow),
      h(headingTag, { id: titleId, class: 'auth-title' }, copy.title),
      h('p', { class: 'auth-subtitle' }, copy.subtitle),
    );

    if (isModal) {
      const closeBtn = h(
        'button',
        {
          type: 'button',
          class: 'auth-modal-close',
          'aria-label': 'Close dialog',
          onclick: () => onClose?.(),
        },
        '×',
      );
      return h('div', { class: 'auth-modal-head' }, textWrap, closeBtn);
    }

    return h('div', { class: 'auth-header' }, textWrap);
  }

  async function completeAuthTransition() {
    await syncNow(db).catch(() => {});
    if (isModal) {
      const user = getUser();
      onClose?.();
      if (typeof onAuthenticated === 'function') {
        await onAuthenticated(user);
      } else if (redirectTo) {
        window.location.assign(safeRedirect);
      }
      return;
    }
    window.location.assign(safeRedirect);
  }

  function renderSignInOrRegister(mode) {
    const copy = getHeaderCopy(mode);
    const banner = createBanner();
    const isRegister = mode === 'register';

    if (pendingBanner) {
      banner.set(pendingBanner.kind, pendingBanner.message, pendingBanner.opts);
      pendingBanner = null;
    } else {
      applyConfigNotice(banner);
    }

    const tabSignIn = h(
      'button',
      {
        type: 'button',
        class: `auth-tab ${!isRegister ? 'is-active' : ''}`,
        'aria-pressed': !isRegister ? 'true' : 'false',
        onclick: () => setMode('signin'),
      },
      'Sign In',
    );
    const tabRegister = h(
      'button',
      {
        type: 'button',
        class: `auth-tab ${isRegister ? 'is-active' : ''}`,
        'aria-pressed': isRegister ? 'true' : 'false',
        onclick: () => setMode('register'),
      },
      'Register',
    );
    const tabs = h('div', { class: 'auth-tabs', role: 'group', 'aria-label': 'Authentication mode' }, tabSignIn, tabRegister);

    const nameField = isRegister
      ? createField({
          name: 'displayName',
          label: 'Display name',
          type: 'text',
          autocomplete: 'name',
          placeholder: 'e.g. Azizbek',
        })
      : null;

    const emailField = createField({
      name: 'email',
      label: 'Email address',
      type: 'email',
      autocomplete: 'email',
      placeholder: 'you@example.com',
    });

    const passwordField = createField({
      name: 'password',
      label: 'Password',
      type: 'password',
      autocomplete: isRegister ? 'new-password' : 'current-password',
      placeholder: isRegister ? 'At least 8 characters' : 'Enter your password',
      hint: isRegister ? 'Minimum 8 characters' : '',
    });

    const confirmField = isRegister
      ? createField({
          name: 'confirmPassword',
          label: 'Confirm password',
          type: 'password',
          autocomplete: 'new-password',
          placeholder: 'Re-enter your password',
        })
      : null;

    const submitBtn = h(
      'button',
      { type: 'submit', class: 'auth-btn auth-btn--primary auth-btn--full' },
      isRegister ? 'Create account' : 'Sign in',
    );

    const guestBtn = isModal
      ? h(
          'button',
          {
            type: 'button',
            class: 'auth-btn auth-btn--secondary auth-btn--full',
            onclick: () => onClose?.(),
          },
          'Continue as Guest',
        )
      : h(
          'a',
          {
            class: 'auth-btn auth-btn--secondary auth-btn--full',
            href: safeRedirect,
          },
          'Continue as Guest',
        );

    const form = h(
      'form',
      {
        class: 'auth-form',
        novalidate: true,
        onsubmit: async (e) => {
          e.preventDefault();
          banner.clear();

          let firstInvalid = null;
          const cleanEmail = emailField.input.value.trim();
          const passVal = passwordField.input.value;

          if (isRegister) {
            const cleanName = nameField.input.value.trim();
            if (!cleanName) {
              nameField.setError('Display name is required.');
              firstInvalid = firstInvalid || nameField.input;
            }
          }

          if (!cleanEmail || !EMAIL_RE.test(cleanEmail)) {
            emailField.setError('Enter a valid email address.');
            firstInvalid = firstInvalid || emailField.input;
          }

          if (isRegister) {
            if (!passVal || passVal.length < 8) {
              passwordField.setError('Password must be at least 8 characters.');
              firstInvalid = firstInvalid || passwordField.input;
            }
            if (confirmField.input.value !== passVal) {
              confirmField.setError('Passwords do not match.');
              firstInvalid = firstInvalid || confirmField.input;
            }
          } else if (!passVal) {
            passwordField.setError('Password is required.');
            firstInvalid = firstInvalid || passwordField.input;
          }

          if (firstInvalid) {
            firstInvalid.focus();
            return;
          }

          await withBusy(submitBtn, isRegister ? 'Creating account...' : 'Signing in...', async () => {
            try {
              if (isRegister) {
                const res = await signUp({
                  email: cleanEmail,
                  password: passVal,
                  displayName: nameField.input.value.trim(),
                });
                if (res.needsConfirm) {
                  setMode('signin', {
                    kind: 'ok',
                    message:
                      'Account created. Check your email inbox to confirm your address before signing in.',
                    opts: { focus: true },
                  });
                  return;
                }
                toast(`Welcome, ${getDisplayName()}!`, 'ok', 2800);
              } else {
                await signIn({ email: cleanEmail, password: passVal });
                toast(`Signed in as ${getDisplayName()}`, 'ok', 2500);
              }
              await completeAuthTransition();
            } catch (err) {
              banner.set('err', err.message || 'Authentication failed. Please try again.', {
                focus: true,
              });
            }
          });
        },
      },
      nameField?.wrap,
      emailField.wrap,
      passwordField.wrap,
      confirmField?.wrap,
      h('div', { class: 'auth-actions' }, submitBtn, guestBtn),
    );

    const footerLinks = h(
      'div',
      { class: 'auth-footer-links' },
      isRegister
        ? h(
            'button',
            { type: 'button', class: 'auth-link', onclick: () => setMode('signin') },
            'Already have an account? Sign in',
          )
        : h(
            'button',
            { type: 'button', class: 'auth-link', onclick: () => setMode('forgot') },
            'Forgot password?',
          ),
      isRegister
        ? h(
            'button',
            { type: 'button', class: 'auth-link', onclick: () => setMode('forgot') },
            'Forgot password?',
          )
        : h(
            'button',
            { type: 'button', class: 'auth-link', onclick: () => setMode('register') },
            'Create an account',
          ),
    );

    root.append(
      renderHeader(copy),
      tabs,
      banner.el,
      renderOAuthSection(banner),
      form,
      footerLinks,
    );
  }

  function renderForgotPassword() {
    const copy = getHeaderCopy('forgot');
    const banner = createBanner();

    if (pendingBanner) {
      banner.set(pendingBanner.kind, pendingBanner.message, pendingBanner.opts);
      pendingBanner = null;
    } else {
      applyConfigNotice(banner);
    }

    const emailField = createField({
      name: 'email',
      label: 'Email address',
      type: 'email',
      autocomplete: 'email',
      placeholder: 'you@example.com',
    });

    const submitBtn = h(
      'button',
      { type: 'submit', class: 'auth-btn auth-btn--primary auth-btn--full' },
      'Send reset link',
    );

    const form = h(
      'form',
      {
        class: 'auth-form',
        novalidate: true,
        onsubmit: async (e) => {
          e.preventDefault();
          banner.clear();
          const cleanEmail = emailField.input.value.trim();
          if (!cleanEmail || !EMAIL_RE.test(cleanEmail)) {
            emailField.setError('Enter a valid email address.');
            emailField.input.focus();
            return;
          }

          await withBusy(submitBtn, 'Sending link...', async () => {
            try {
              const res = await resetPasswordForEmail(
                cleanEmail,
                `${window.location.origin}/auth/reset`,
              );
              banner.set('ok', res.message, { focus: true });
            } catch (err) {
              banner.set('err', err.message || 'Could not send reset email.', { focus: true });
            }
          });
        },
      },
      emailField.wrap,
      h('div', { class: 'auth-actions' }, submitBtn),
    );

    const footerLinks = h(
      'div',
      { class: 'auth-footer-links' },
      h(
        'button',
        { type: 'button', class: 'auth-link', onclick: () => setMode('signin') },
        'Back to Sign In',
      ),
      h(
        'button',
        { type: 'button', class: 'auth-link', onclick: () => setMode('register') },
        'Create an account',
      ),
    );

    root.append(renderHeader(copy), banner.el, form, footerLinks);
  }

  function renderResetPassword() {
    const copy = getHeaderCopy('reset');
    const banner = createBanner();
    const user = getUser();
    const recoveryActions = [
      { label: 'Request a new reset link', onClick: () => setMode('forgot') },
      { label: 'Back to Sign In', onClick: () => setMode('signin') },
    ];

    const hadPendingErr = pendingBanner?.kind === 'err' && Boolean(pendingBanner?.message);
    if (pendingBanner) {
      const opts = { ...(pendingBanner.opts || {}) };
      if (!user && hadPendingErr && (!opts.actions || opts.actions.length === 0)) {
        opts.actions = recoveryActions;
      }
      banner.set(pendingBanner.kind, pendingBanner.message, opts);
      pendingBanner = null;
    }

    if (!user && !hadPendingErr) {
      banner.set(
        'err',
        'No active password recovery session was found. Your reset link may have expired or been opened in another browser.',
        { actions: recoveryActions },
      );
    }

    const newPassField = createField({
      name: 'newPassword',
      label: 'New password',
      type: 'password',
      autocomplete: 'new-password',
      placeholder: 'At least 8 characters',
      hint: 'Minimum 8 characters',
    });

    const confirmField = createField({
      name: 'confirmNewPassword',
      label: 'Confirm new password',
      type: 'password',
      autocomplete: 'new-password',
      placeholder: 'Re-enter new password',
    });

    const submitBtn = h(
      'button',
      { type: 'submit', class: 'auth-btn auth-btn--primary auth-btn--full' },
      'Update password',
    );
    if (!user) {
      newPassField.input.disabled = true;
      confirmField.input.disabled = true;
      submitBtn.disabled = true;
    }

    const form = h(
      'form',
      {
        class: 'auth-form',
        novalidate: true,
        onsubmit: async (e) => {
          e.preventDefault();
          banner.clear();

          const p1 = newPassField.input.value;
          const p2 = confirmField.input.value;
          let firstInvalid = null;

          if (!p1 || p1.length < 8) {
            newPassField.setError('Password must be at least 8 characters.');
            firstInvalid = firstInvalid || newPassField.input;
          }
          if (p2 !== p1) {
            confirmField.setError('Passwords do not match.');
            firstInvalid = firstInvalid || confirmField.input;
          }
          if (firstInvalid) {
            firstInvalid.focus();
            return;
          }

          await withBusy(submitBtn, 'Updating password...', async () => {
            try {
              await updatePassword(p1);
              newPassField.input.value = '';
              confirmField.input.value = '';
              toast('Password updated', 'ok', 2800);
              banner.set('ok', 'Your password has been updated. You can continue to your dashboard.', {
                focus: true,
                actions: isModal
                  ? [{ label: 'Continue', onClick: () => onClose?.() }]
                  : [{ label: 'Continue to Dashboard', href: safeRedirect }],
              });
            } catch (err) {
              banner.set('err', err.message || 'Could not update password.', { focus: true });
            }
          });
        },
      },
      newPassField.wrap,
      confirmField.wrap,
      h('div', { class: 'auth-actions' }, submitBtn),
    );

    const footerLinks = h(
      'div',
      { class: 'auth-footer-links' },
      h(
        'button',
        { type: 'button', class: 'auth-link', onclick: () => setMode('forgot') },
        'Request another reset link',
      ),
      isModal
        ? h(
            'button',
            { type: 'button', class: 'auth-link', onclick: () => setMode('signin') },
            'Back to Sign In',
          )
        : h('a', { class: 'auth-link', href: safeRedirect }, 'Continue to Dashboard'),
    );

    root.append(renderHeader(copy), banner.el, form, footerLinks);
  }

  function renderAccountView() {
    const user = getUser();
    if (!user) {
      setMode('signin', {
        kind: 'info',
        message: 'Sign in to view and manage your account settings.',
      });
      return;
    }

    const copy = getHeaderCopy('account');
    const banner = createBanner();
    if (pendingBanner) {
      banner.set(pendingBanner.kind, pendingBanner.message, pendingBanner.opts);
      pendingBanner = null;
    }

    const avatarEl = h('div', { class: 'auth-avatar', 'aria-hidden': 'true' });
    const nameHeadingEl = h('p', { class: 'auth-identity-name' });
    const emailTextEl = h('p', { class: 'auth-identity-email' }, user.email || '');

    const refreshIdentity = () => {
      const display = getDisplayName() || 'Learner';
      avatarEl.textContent = display.trim().charAt(0).toUpperCase() || 'R';
      nameHeadingEl.textContent = display;
      emailTextEl.textContent = getUser()?.email || '';
    };
    refreshIdentity();
    unsubAuth = onAuthChange(() => refreshIdentity());

    const headActions = !isModal
      ? h(
          'div',
          { class: 'auth-actions auth-actions--row' },
          h('a', { class: 'auth-btn auth-btn--primary', href: safeRedirect }, 'Open Dashboard'),
          h('a', { class: 'auth-btn auth-btn--secondary', href: '/dashboard/reading/' }, 'Reading Lab'),
        )
      : null;

    const accountHead = h(
      'div',
      { class: 'auth-account-head' },
      h(
        'div',
        { class: 'auth-identity' },
        avatarEl,
        h('div', { class: 'auth-identity-text' }, nameHeadingEl, emailTextEl),
      ),
      headActions,
    );

    // 1) Profile Display Name Section
    const displayNameField = createField({
      name: 'profileDisplayName',
      label: 'Display name',
      type: 'text',
      autocomplete: 'name',
      value: getDisplayName(),
      placeholder: 'Your display name',
    });
    const saveProfileBtn = h(
      'button',
      { type: 'submit', class: 'auth-btn auth-btn--primary' },
      'Save display name',
    );
    const profileForm = h(
      'form',
      {
        class: 'auth-form',
        novalidate: true,
        onsubmit: async (e) => {
          e.preventDefault();
          banner.clear();
          const cleanName = displayNameField.input.value.trim();
          if (!cleanName) {
            displayNameField.setError('Display name cannot be empty.');
            displayNameField.input.focus();
            return;
          }
          await withBusy(saveProfileBtn, 'Saving...', async () => {
            try {
              await updateProfile({ displayName: cleanName });
              refreshIdentity();
              toast('Profile updated', 'ok', 2500);
              banner.set('ok', 'Display name updated successfully.');
            } catch (err) {
              banner.set('err', err.message || 'Could not update display name.', { focus: true });
            }
          });
        },
      },
      displayNameField.wrap,
      h('div', { class: 'auth-actions auth-actions--row' }, saveProfileBtn),
    );
    const profileSection = h(
      'section',
      { class: 'auth-section', 'aria-label': 'Profile details' },
      h('h3', { class: 'auth-section-title' }, 'Profile'),
      profileForm,
    );

    // 2) Change Password Section
    const newPassField = createField({
      name: 'accountNewPassword',
      label: 'New password',
      type: 'password',
      autocomplete: 'new-password',
      placeholder: 'At least 8 characters',
      hint: 'Minimum 8 characters',
    });
    const confirmPassField = createField({
      name: 'accountConfirmPassword',
      label: 'Confirm new password',
      type: 'password',
      autocomplete: 'new-password',
      placeholder: 'Re-enter new password',
    });
    const changePassBtn = h(
      'button',
      { type: 'submit', class: 'auth-btn auth-btn--secondary' },
      'Change password',
    );
    const passForm = h(
      'form',
      {
        class: 'auth-form',
        novalidate: true,
        onsubmit: async (e) => {
          e.preventDefault();
          banner.clear();
          const p1 = newPassField.input.value;
          const p2 = confirmPassField.input.value;
          let firstInvalid = null;

          if (!p1 || p1.length < 8) {
            newPassField.setError('Password must be at least 8 characters.');
            firstInvalid = firstInvalid || newPassField.input;
          }
          if (p2 !== p1) {
            confirmPassField.setError('Passwords do not match.');
            firstInvalid = firstInvalid || confirmPassField.input;
          }
          if (firstInvalid) {
            firstInvalid.focus();
            return;
          }

          await withBusy(changePassBtn, 'Updating...', async () => {
            try {
              await updatePassword(p1);
              newPassField.input.value = '';
              confirmPassField.input.value = '';
              toast('Password changed', 'ok', 2500);
              banner.set('ok', 'Password updated successfully.');
            } catch (err) {
              banner.set('err', err.message || 'Could not update password.', { focus: true });
            }
          });
        },
      },
      newPassField.wrap,
      confirmPassField.wrap,
      h('div', { class: 'auth-actions auth-actions--row' }, changePassBtn),
    );
    const passwordSection = h(
      'section',
      { class: 'auth-section', 'aria-label': 'Security' },
      h('h3', { class: 'auth-section-title' }, 'Change Password'),
      passForm,
    );

    // 3) Local-to-Cloud Sync Status Section
    const syncBadge = h('span', { class: 'auth-sync-badge' }, 'Idle');
    const syncMeta = h('p', { class: 'auth-sync-meta' });
    const syncNowBtn = h(
      'button',
      { type: 'button', class: 'auth-btn auth-btn--secondary' },
      'Sync Now',
    );

    const renderSyncState = (st) => {
      const meta = syncBadgeMeta(st);
      syncBadge.className = `auth-sync-badge ${meta.cls}`;
      syncBadge.textContent = meta.label;
      const parts = [formatSyncTimestamp(st.lastSyncedAt)];
      if (st.message) parts.push(st.message);
      syncMeta.textContent = parts.join(' · ');
    };
    renderSyncState(getSyncStatus());
    unsubSync = onSyncChange(renderSyncState);

    syncNowBtn.addEventListener('click', async () => {
      banner.clear();
      await withBusy(syncNowBtn, 'Syncing...', async () => {
        try {
          const res = await syncNow(db);
          toast(`Synced (${res.pushed} pushed, ${res.pulled} pulled)`, 'ok', 2400);
          onSyncComplete?.(res);
        } catch (err) {
          banner.set('err', err.message || 'Cloud sync failed.', { focus: true });
        }
      });
    });

    const syncSection = h(
      'section',
      { class: 'auth-section auth-sync-card', 'aria-label': 'Cloud synchronization' },
      h(
        'div',
        { class: 'auth-sync-row' },
        h('h3', { class: 'auth-section-title', style: 'margin:0' }, 'Local-to-Cloud Sync'),
        syncBadge,
      ),
      syncMeta,
      h('div', { class: 'auth-actions auth-actions--row' }, syncNowBtn),
    );

    // 4) Sign Out Action
    const signOutBtn = h(
      'button',
      {
        type: 'button',
        class: 'auth-btn auth-btn--danger',
        onclick: async () => {
          await withBusy(signOutBtn, 'Signing out...', async () => {
            await signOut();
            toast('Signed out (Guest mode)', 'info', 2400);
            if (isModal) {
              onClose?.();
              onSignOut?.();
            } else {
              onSignOut?.();
              setMode('signin', {
                kind: 'info',
                message: 'You have signed out. Your local IndexedDB study data remains available in Guest Mode.',
              });
            }
          });
        },
      },
      'Sign out',
    );

    const footerActions = h(
      'div',
      { class: 'auth-actions auth-actions--row', style: 'justify-content:space-between' },
      signOutBtn,
      isModal
        ? h(
            'button',
            { type: 'button', class: 'auth-btn auth-btn--secondary', onclick: () => onClose?.() },
            'Close',
          )
        : null,
    );

    root.append(
      renderHeader(copy),
      banner.el,
      h(
        'div',
        { class: 'auth-account-grid' },
        accountHead,
        profileSection,
        passwordSection,
        syncSection,
        footerActions,
      ),
    );
  }

  function setMode(nextMode, bannerOverride = null) {
    cleanupViewListeners();
    currentMode = nextMode;
    if (bannerOverride) pendingBanner = bannerOverride;
    root.innerHTML = '';

    if (!isModal) {
      root.className = nextMode === 'account' ? 'auth-card auth-card--wide' : 'auth-card';
    }

    if (nextMode === 'account') renderAccountView();
    else if (nextMode === 'forgot') renderForgotPassword();
    else if (nextMode === 'reset') renderResetPassword();
    else if (nextMode === 'register') renderSignInOrRegister('register');
    else renderSignInOrRegister('signin');
  }

  setMode(currentMode);

  return {
    el: root,
    setMode,
    destroy: cleanupViewListeners,
  };
}

function getFocusableElements(container) {
  return [
    ...container.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ].filter((el) => !el.hidden && el.offsetParent !== null);
}

async function openModalShell({ mode, wide = false, buildController, seq = ++modalOpenSeq }) {
  if (seq !== modalOpenSeq) return null;
  await ensureAuthStyles();
  if (seq !== modalOpenSeq) return null;
  if (!getConfigStatus().loaded) {
    await initAuth();
    if (seq !== modalOpenSeq) return null;
  }

  if (activeModalClose) activeModalClose();
  for (const stale of document.querySelectorAll('.auth-modal-back')) {
    stale.remove();
  }

  const prevFocus = document.activeElement;
  const titleId = nextId('auth-modal-title');
  const back = h('div', { class: 'auth-modal-back', role: 'presentation' });
  const dialog = h('div', {
    class: `auth-modal ${wide ? 'auth-modal--wide' : ''}`,
    role: 'dialog',
    'aria-modal': 'true',
    'aria-labelledby': titleId,
  });

  let closed = false;
  let controller = null;

  const close = () => {
    if (closed) return;
    closed = true;
    controller?.destroy?.();
    back.remove();
    document.removeEventListener('keydown', onKeyDown, true);
    if (activeModalClose === close) activeModalClose = null;
    if (prevFocus && typeof prevFocus.focus === 'function' && prevFocus.isConnected) {
      prevFocus.focus();
    }
  };

  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
      return;
    }
    if (e.key === 'Tab') {
      const focusables = getFocusableElements(dialog);
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  controller = buildController({ titleId, close, mode });
  dialog.append(controller.el);
  back.append(dialog);
  back.addEventListener('mousedown', (e) => {
    if (e.target === back) close();
  });
  activeModalClose = close;
  document.addEventListener('keydown', onKeyDown, true);
  document.body.append(back);

  setTimeout(() => {
    if (closed) return;
    const firstInput = dialog.querySelector('input:not([disabled])');
    const firstFocus = firstInput || getFocusableElements(dialog)[0];
    firstFocus?.focus?.();
  }, 20);

  return { close };
}

export async function openAuthModal({
  mode = 'signin',
  redirectTo = '/dashboard',
  onAuthenticated = null,
} = {}) {
  const validModes = new Set(['signin', 'register', 'forgot', 'reset']);
  const safeMode = validModes.has(mode) ? mode : 'signin';
  return openModalShell({
    mode: safeMode,
    wide: false,
    buildController: ({ titleId, close }) =>
      createAuthController({
        initialMode: safeMode,
        redirectTo,
        isModal: true,
        onClose: close,
        onAuthenticated,
        titleId,
      }),
  });
}

export async function openAccountModal({ onSignOut = null, onSyncComplete = null } = {}) {
  const seq = ++modalOpenSeq;
  if (!getConfigStatus().loaded) {
    await initAuth();
    if (seq !== modalOpenSeq) return null;
  }
  if (!getUser()) {
    return openModalShell({
      seq,
      mode: 'signin',
      wide: false,
      buildController: ({ titleId, close }) =>
        createAuthController({
          initialMode: 'signin',
          redirectTo: null,
          isModal: true,
          onClose: close,
          onAuthenticated: () => openAccountModal({ onSignOut, onSyncComplete }),
          titleId,
        }),
    });
  }
  return openModalShell({
    seq,
    mode: 'account',
    wide: true,
    buildController: ({ titleId, close }) =>
      createAuthController({
        initialMode: 'account',
        redirectTo: '/dashboard',
        isModal: true,
        onClose: close,
        onSignOut,
        onSyncComplete,
        titleId,
      }),
  });
}

export async function mountAuthPage(container) {
  if (!container) return null;
  await ensureAuthStyles();
  await initAuth();
  const cb = await handleAuthCallback();

  const qs = new URLSearchParams(window.location.search);
  const path = window.location.pathname;
  const safeRedirect = sanitizeRedirect(
    qs.get('next') || qs.get('redirect') || qs.get('redirectTo'),
    '/dashboard',
  );

  // Completed OAuth or email confirmation callback -> sync local guest data and navigate to safeRedirect
  if (cb.session && cb.type !== 'recovery') {
    await syncNow(db).catch(() => {});
    window.location.assign(safeRedirect);
    return null;
  }

  let requestedMode = 'signin';
  const queryMode = qs.get('mode');
  if (cb.type === 'recovery' || path.startsWith('/auth/reset')) {
    requestedMode = 'reset';
  } else if (path.startsWith('/register')) {
    requestedMode = 'register';
  } else if (path.startsWith('/login')) {
    requestedMode = 'signin';
  } else if (['signin', 'register', 'forgot', 'reset', 'account'].includes(queryMode)) {
    requestedMode = queryMode;
  } else if (getUser()) {
    requestedMode = 'account';
  }

  if ((requestedMode === 'signin' || requestedMode === 'register') && getUser() && !cb.error) {
    requestedMode = 'account';
  }

  let initialBanner = null;
  if (cb.error) {
    initialBanner = {
      kind: 'err',
      message: cb.error,
      opts: { focus: true },
    };
  } else if (cb.type === 'recovery' && cb.session) {
    initialBanner = {
      kind: 'ok',
      message: 'Recovery link verified. Enter and confirm your new password below.',
    };
  }

  container.className =
    requestedMode === 'account' ? 'auth-page-shell auth-page-shell--wide' : 'auth-page-shell';
  container.innerHTML = '';

  const controller = createAuthController({
    initialMode: requestedMode,
    redirectTo: safeRedirect,
    isModal: false,
    titleId: nextId('auth-page-title'),
    initialBanner,
  });

  // Sync outer shell width class if user switches between signin and account
  const origSetMode = controller.setMode;
  controller.setMode = (nextMode, bannerOverride) => {
    container.className =
      nextMode === 'account' ? 'auth-page-shell auth-page-shell--wide' : 'auth-page-shell';
    origSetMode(nextMode, bannerOverride);
  };

  container.append(controller.el);
  return controller;
}
