import assert from 'node:assert/strict';
import {
  attachCollectors,
  assertNoHorizontalOverflow,
  createIsolatedContext,
  createSuiteRunner,
  getAlertText,
  installSupabaseMock,
  isVioletColorString,
  pathnameOf,
  readIndexedDBStore,
  seedIndexedDB,
} from './lib/harness.mjs';

async function findEmailInput(page) {
  const byLabel = page.getByLabel(/email/i).first();
  if ((await byLabel.count()) > 0) return byLabel;
  const fallback = page.locator('input[type="email"], input[name*="email" i]').first();
  assert.ok((await fallback.count()) > 0, 'Email input not found on page');
  return fallback;
}

async function findPasswordInputs(page) {
  const loc = page.locator('input[type="password"]');
  assert.ok((await loc.count()) > 0, 'Password input not found on page');
  return loc;
}

async function findAuthSubmitButton(page, regex) {
  const submit = page.locator('form button[type="submit"], form input[type="submit"]').filter({ hasText: regex }).first();
  if ((await submit.count()) > 0) return submit;
  const fallback = page.locator('form button:not([type="button"])').filter({ hasText: regex }).first();
  assert.ok((await fallback.count()) > 0, `Submit button matching ${regex} not found`);
  return fallback;
}

async function switchAuthModeIfNeeded(page, modeName, modeQuery) {
  const tabOrBtn = page
    .getByRole('tab', { name: modeName })
    .or(page.getByRole('button', { name: modeName }))
    .or(page.getByRole('link', { name: modeName }))
    .first();
  if ((await tabOrBtn.count()) > 0 && (await tabOrBtn.isVisible())) {
    await tabOrBtn.click();
    await page.waitForTimeout(100);
  } else if (modeQuery) {
    const u = new URL(page.url());
    u.searchParams.set('mode', modeQuery);
    await page.goto(u.toString(), { waitUntil: 'domcontentloaded' });
  }
}

async function assertValidationBlocked(page, inputsToCheck = [], { disallowPathPrefix = '/dashboard' } = {}) {
  const currentPath = pathnameOf(page.url());
  assert.ok(
    !currentPath.startsWith(disallowPathPrefix),
    `Expected validation to block navigation, but URL moved to ${currentPath}`
  );

  let targetInvalid = false;
  const inspectedInputs = [];
  for (const loc of inputsToCheck) {
    const count = await loc.count();
    for (let i = 0; i < count; i++) {
      const el = loc.nth(i);
      if (await el.isVisible().catch(() => false)) {
        const res = await el.evaluate((node) => ({
          id: node.id || node.name || node.type || 'input',
          ariaInvalid: node.getAttribute('aria-invalid') === 'true',
          nativeInvalid: typeof node.checkValidity === 'function' ? !node.checkValidity() : false,
        }));
        inspectedInputs.push(res);
        if (res.ariaInvalid || res.nativeInvalid) {
          targetInvalid = true;
        }
      }
    }
  }

  const domState = await page.evaluate((hasExplicitTargets) => {
    const fallbackInputInvalid = hasExplicitTargets
      ? false
      : [...document.querySelectorAll('form input')].some(
          (el) => el.offsetParent !== null && (el.getAttribute('aria-invalid') === 'true' || !el.checkValidity())
        );
    const alerts = [...document.querySelectorAll('[role="alert"], [aria-live="assertive"], .field-error, .error, .err')]
      .filter((e) => e.offsetParent !== null || e.getClientRects().length > 0)
      .map((e) => e.textContent?.trim() || '')
      .filter(Boolean);
    return { fallbackInputInvalid, alerts };
  }, inputsToCheck.length > 0);

  const hasValidTargetOrAlert = targetInvalid || domState.fallbackInputInvalid || domState.alerts.length > 0;
  assert.ok(
    hasValidTargetOrAlert,
    `Expected target input aria-invalid/native validity failure or visible [role="alert"]/[aria-live="assertive"] message; inspected=${JSON.stringify(inspectedInputs)}, dom=${JSON.stringify(domState)}`
  );
}

export async function run({ baseUrl, browser }) {
  const { check, results } = createSuiteRunner(2, 'Tier 2 — Validation, Boundaries & Error Handling');

  // ---- F5: Auth Client-Side Validation Boundaries ------------------------
  {
    const ctx = await createIsolatedContext(browser);
    const mock = await installSupabaseMock(ctx, {
      seedUsers: [{ email: 'learner@example.com', password: 'password123', displayName: 'Learner' }],
    });
    const page = await ctx.newPage();
    const col = attachCollectors(page, baseUrl);

    try {
      await check('F5', 'Sign In: empty email & password blocks submission with accessible feedback and 0 network calls', async () => {
        mock.resetCalls();
        col.reset();
        await page.goto(`${baseUrl}/auth?mode=signin`, { waitUntil: 'networkidle' });
        const emailInput = await findEmailInput(page);
        const pwInput = (await findPasswordInputs(page)).first();
        const submit = await findAuthSubmitButton(page, /sign in|log in/i);
        await submit.click();
        await page.waitForTimeout(100);
        assert.equal(mock.getCalls('POST', '/auth/v1/token').length, 0);
        await assertValidationBlocked(page, [emailInput, pwInput]);
        col.assertClean('signin empty');
      });

      await check('F5', 'Sign In: invalid email format ("not-an-email") blocks submission with 0 network calls', async () => {
        mock.resetCalls();
        await page.goto(`${baseUrl}/auth?mode=signin`, { waitUntil: 'networkidle' });
        const emailInput = await findEmailInput(page);
        await emailInput.fill('not-an-email');
        await (await findPasswordInputs(page)).first().fill('password123');
        await (await findAuthSubmitButton(page, /sign in|log in/i)).click();
        await page.waitForTimeout(100);
        assert.equal(mock.getCalls('POST', '/auth/v1/token').length, 0);
        await assertValidationBlocked(page, [emailInput]);
      });

      await check('F5', 'Sign In: email missing domain ("user@") blocks submission with 0 network calls', async () => {
        mock.resetCalls();
        await page.goto(`${baseUrl}/auth?mode=signin`, { waitUntil: 'networkidle' });
        const emailInput = await findEmailInput(page);
        await emailInput.fill('user@');
        await (await findPasswordInputs(page)).first().fill('password123');
        await (await findAuthSubmitButton(page, /sign in|log in/i)).click();
        await page.waitForTimeout(100);
        assert.equal(mock.getCalls('POST', '/auth/v1/token').length, 0);
        await assertValidationBlocked(page, [emailInput]);
      });

      await check('F5', 'Sign In: valid email with empty password blocks submission with 0 network calls', async () => {
        mock.resetCalls();
        await page.goto(`${baseUrl}/auth?mode=signin`, { waitUntil: 'networkidle' });
        await (await findEmailInput(page)).fill('learner@example.com');
        const pwInput = (await findPasswordInputs(page)).first();
        await pwInput.fill('');
        await (await findAuthSubmitButton(page, /sign in|log in/i)).click();
        await page.waitForTimeout(100);
        assert.equal(mock.getCalls('POST', '/auth/v1/token').length, 0);
        await assertValidationBlocked(page, [pwInput]);
      });

      await check('F5', 'Sign In: invalid credentials (400) renders accessible alert without crashing', async () => {
        mock.resetCalls();
        col.reset();
        await page.goto(`${baseUrl}/auth?mode=signin`, { waitUntil: 'networkidle' });
        await (await findEmailInput(page)).fill('learner@example.com');
        await (await findPasswordInputs(page)).first().fill('wrong-pass-999');
        await (await findAuthSubmitButton(page, /sign in|log in/i)).click();
        await page.waitForTimeout(250);
        assert.equal(mock.getCalls('POST', '/auth/v1/token').length, 1);
        const alertTxt = await getAlertText(page);
        assert.match(alertTxt, /invalid|wrong|credential|error|failed/i, `Expected accessible error alert, got "${alertTxt}"`);
        col.assertClean('signin wrong password', { allowConsoleErrorPatterns: [/400|invalid/i] });
      });

      await check('F5', 'Register: empty fields block submission with 0 /auth/v1/signup calls', async () => {
        mock.resetCalls();
        col.reset();
        await page.goto(`${baseUrl}/auth?mode=register`, { waitUntil: 'networkidle' });
        await switchAuthModeIfNeeded(page, /register|sign up|create account/i, 'register');
        const emailInput = await findEmailInput(page);
        const pwInputs = await findPasswordInputs(page);
        await (await findAuthSubmitButton(page, /create account|register|sign up/i)).click();
        await page.waitForTimeout(100);
        assert.equal(mock.getCalls('POST', '/auth/v1/signup').length, 0);
        await assertValidationBlocked(page, [emailInput, pwInputs.first()]);
      });

      await check('F5', 'Register: invalid email ("bad@") blocks submission with 0 /auth/v1/signup calls', async () => {
        mock.resetCalls();
        await page.goto(`${baseUrl}/auth?mode=register`, { waitUntil: 'networkidle' });
        await switchAuthModeIfNeeded(page, /register|sign up|create account/i, 'register');
        const emailInput = await findEmailInput(page);
        await emailInput.fill('bad@');
        const pwInputs = await findPasswordInputs(page);
        for (let i = 0; i < (await pwInputs.count()); i++) await pwInputs.nth(i).fill('password123');
        await (await findAuthSubmitButton(page, /create account|register|sign up/i)).click();
        await page.waitForTimeout(100);
        assert.equal(mock.getCalls('POST', '/auth/v1/signup').length, 0);
        await assertValidationBlocked(page, [emailInput]);
      });

      await check('F5', 'Register: short password ("123") blocks submission with accessible error', async () => {
        mock.resetCalls();
        await page.goto(`${baseUrl}/auth?mode=register`, { waitUntil: 'networkidle' });
        await switchAuthModeIfNeeded(page, /register|sign up|create account/i, 'register');
        await (await findEmailInput(page)).fill('newuser@example.com');
        const pwInputs = await findPasswordInputs(page);
        for (let i = 0; i < (await pwInputs.count()); i++) await pwInputs.nth(i).fill('123');
        await (await findAuthSubmitButton(page, /create account|register|sign up/i)).click();
        await page.waitForTimeout(100);
        assert.equal(mock.getCalls('POST', '/auth/v1/signup').length, 0);
        await assertValidationBlocked(page, [pwInputs.first()]);
      });

      await check('F5', 'Register: 5-char boundary password ("12345") or confirm mismatch blocks submission', async () => {
        mock.resetCalls();
        await page.goto(`${baseUrl}/auth?mode=register`, { waitUntil: 'networkidle' });
        await switchAuthModeIfNeeded(page, /register|sign up|create account/i, 'register');
        await (await findEmailInput(page)).fill('newuser@example.com');
        const pwInputs = await findPasswordInputs(page);
        const pwCount = await pwInputs.count();
        const targets = [];
        if (pwCount >= 2) {
          await pwInputs.nth(0).fill('password123');
          await pwInputs.nth(1).fill('different456');
          targets.push(pwInputs.nth(0), pwInputs.nth(1));
        } else {
          await pwInputs.first().fill('12345');
          targets.push(pwInputs.first());
        }
        await (await findAuthSubmitButton(page, /create account|register|sign up/i)).click();
        await page.waitForTimeout(100);
        assert.equal(mock.getCalls('POST', '/auth/v1/signup').length, 0);
        await assertValidationBlocked(page, targets);
      });

      await check('F5', 'Register: duplicate email returns accessible server error banner', async () => {
        mock.resetCalls();
        await page.goto(`${baseUrl}/auth?mode=register`, { waitUntil: 'networkidle' });
        await switchAuthModeIfNeeded(page, /register|sign up|create account/i, 'register');
        await (await findEmailInput(page)).fill('learner@example.com');
        const pwInputs = await findPasswordInputs(page);
        for (let i = 0; i < (await pwInputs.count()); i++) await pwInputs.nth(i).fill('password123');
        const nameInput = page.getByLabel(/display name|name/i).first();
        if ((await nameInput.count()) > 0 && (await nameInput.isVisible())) await nameInput.fill('Dup User');
        await (await findAuthSubmitButton(page, /create account|register|sign up/i)).click();
        await page.waitForTimeout(250);
        assert.equal(mock.getCalls('POST', '/auth/v1/signup').length, 1);
        const alertTxt = await getAlertText(page);
        assert.match(alertTxt, /already|registered|exists|error|failed/i);
      });

      await check('F5', 'Forgot Password: empty email blocks /auth/v1/recover', async () => {
        mock.resetCalls();
        await page.goto(`${baseUrl}/auth?mode=forgot`, { waitUntil: 'networkidle' });
        await switchAuthModeIfNeeded(page, /forgot/i, 'forgot');
        const emailInput = await findEmailInput(page);
        await emailInput.fill('');
        await (await findAuthSubmitButton(page, /send|reset|recover/i)).click();
        await page.waitForTimeout(100);
        assert.equal(mock.getCalls('POST', '/auth/v1/recover').length, 0);
        await assertValidationBlocked(page, [emailInput]);
      });

      await check('F5', 'Forgot Password: invalid email ("bad-format") blocks /auth/v1/recover', async () => {
        mock.resetCalls();
        await page.goto(`${baseUrl}/auth?mode=forgot`, { waitUntil: 'networkidle' });
        await switchAuthModeIfNeeded(page, /forgot/i, 'forgot');
        const emailInput = await findEmailInput(page);
        await emailInput.fill('bad-format');
        await (await findAuthSubmitButton(page, /send|reset|recover/i)).click();
        await page.waitForTimeout(100);
        assert.equal(mock.getCalls('POST', '/auth/v1/recover').length, 0);
        await assertValidationBlocked(page, [emailInput]);
      });

      await check('F5', 'Forgot Password: whitespace-only email blocks /auth/v1/recover', async () => {
        mock.resetCalls();
        await page.goto(`${baseUrl}/auth?mode=forgot`, { waitUntil: 'networkidle' });
        await switchAuthModeIfNeeded(page, /forgot/i, 'forgot');
        const emailInput = await findEmailInput(page);
        await emailInput.fill('   ');
        await (await findAuthSubmitButton(page, /send|reset|recover/i)).click();
        await page.waitForTimeout(100);
        assert.equal(mock.getCalls('POST', '/auth/v1/recover').length, 0);
        await assertValidationBlocked(page, [emailInput]);
      });

      await check('F5', 'Reset Password callback: short password ("12345") blocks PUT /auth/v1/user', async () => {
        mock.resetCalls();
        await page.goto(`${baseUrl}/auth/reset#access_token=recovery_tok_1&type=recovery`, { waitUntil: 'networkidle' });
        const pwInputs = await findPasswordInputs(page);
        for (let i = 0; i < (await pwInputs.count()); i++) await pwInputs.nth(i).fill('12345');
        await (await findAuthSubmitButton(page, /update|save|reset/i)).click();
        await page.waitForTimeout(100);
        assert.equal(mock.getCalls('PUT', '/auth/v1/user').length, 0);
        await assertValidationBlocked(page, [pwInputs.first()]);
      });

      await check('F5', 'Reset Password callback: mismatched confirm password or empty input blocks PUT /auth/v1/user', async () => {
        mock.resetCalls();
        await page.goto(`${baseUrl}/auth/reset#access_token=recovery_tok_1&type=recovery`, { waitUntil: 'networkidle' });
        const pwInputs = await findPasswordInputs(page);
        const cnt = await pwInputs.count();
        const targets = [];
        if (cnt >= 2) {
          await pwInputs.nth(0).fill('newsecret123');
          await pwInputs.nth(1).fill('mismatch999');
          targets.push(pwInputs.nth(0), pwInputs.nth(1));
        } else {
          await pwInputs.first().fill('');
          targets.push(pwInputs.first());
        }
        await (await findAuthSubmitButton(page, /update|save|reset/i)).click();
        await page.waitForTimeout(100);
        assert.equal(mock.getCalls('PUT', '/auth/v1/user').length, 0);
        await assertValidationBlocked(page, targets);
      });

      await check('F5', 'Reset Password callback: empty password blocks PUT /auth/v1/user', async () => {
        mock.resetCalls();
        await page.goto(`${baseUrl}/auth/reset#access_token=recovery_tok_1&type=recovery`, { waitUntil: 'networkidle' });
        const pwInputs = await findPasswordInputs(page);
        for (let i = 0; i < (await pwInputs.count()); i++) await pwInputs.nth(i).fill('');
        await (await findAuthSubmitButton(page, /update|save|reset/i)).click();
        await page.waitForTimeout(100);
        assert.equal(mock.getCalls('PUT', '/auth/v1/user').length, 0);
        await assertValidationBlocked(page, [pwInputs.first()]);
      });

      await check('F7', 'Account view: empty display name update prevents invalid submission cleanly', async () => {
        const sess = mock.issueSession([...mock.state.usersById.values()][0]);
        await page.goto(`${baseUrl}/auth`, { waitUntil: 'domcontentloaded' });
        await page.evaluate((s) => localStorage.setItem('rr-auth-session', JSON.stringify(s)), sess);
        await page.goto(`${baseUrl}/auth?mode=account`, { waitUntil: 'networkidle' });
        mock.resetCalls();
        const nameInput = page.getByLabel(/display name/i).first();
        assert.ok((await nameInput.count()) > 0, 'Display Name input not found in Account view');
        await nameInput.fill('');
        const saveBtn = page.getByRole('button', { name: /save|update.*name|update profile/i }).first();
        assert.ok((await saveBtn.count()) > 0, 'Save/Update Profile button not found in Account view');
        await saveBtn.click();
        await page.waitForTimeout(100);
        assert.equal(mock.getCalls('PUT', '/auth/v1/user').length, 0);
        await assertValidationBlocked(page, [nameInput]);
      });

      await check('F7', 'Account view: change password with short password ("123") blocks PUT /auth/v1/user', async () => {
        mock.resetCalls();
        await page.goto(`${baseUrl}/auth?mode=account`, { waitUntil: 'networkidle' });
        const pwInputs = await findPasswordInputs(page);
        assert.ok((await pwInputs.count()) > 0, 'Account view should expose password change field');
        for (let i = 0; i < (await pwInputs.count()); i++) await pwInputs.nth(i).fill('123');
        const btn = page.getByRole('button', { name: /change password|update password/i }).first();
        assert.ok((await btn.count()) > 0, 'Change Password button not found in Account view');
        await btn.click();
        await page.waitForTimeout(100);
        assert.equal(mock.getCalls('PUT', '/auth/v1/user').length, 0);
        await assertValidationBlocked(page, [pwInputs.first()]);
      });

      await check('F7', 'Account view: change password with empty or mismatched fields blocks PUT /auth/v1/user', async () => {
        mock.resetCalls();
        await page.goto(`${baseUrl}/auth?mode=account`, { waitUntil: 'networkidle' });
        const pwInputs = await findPasswordInputs(page);
        const targets = [];
        if ((await pwInputs.count()) >= 2) {
          await pwInputs.nth(0).fill('validpass123');
          await pwInputs.nth(1).fill('otherpass456');
          targets.push(pwInputs.nth(0), pwInputs.nth(1));
        } else {
          await pwInputs.first().fill('');
          targets.push(pwInputs.first());
        }
        const btn = page.getByRole('button', { name: /change password|update password/i }).first();
        assert.ok((await btn.count()) > 0, 'Change Password button not found in Account view');
        await btn.click();
        await page.waitForTimeout(100);
        assert.equal(mock.getCalls('PUT', '/auth/v1/user').length, 0);
        await assertValidationBlocked(page, targets);
      });

      await check('F6', 'Auth callback error params (?error=access_denied) render accessible notice without crashing', async () => {
        col.reset();
        await page.evaluate(() => localStorage.removeItem('rr-auth-session'));
        await page.goto(`${baseUrl}/auth/callback?error=access_denied&error_description=User+cancelled+login`, {
          waitUntil: 'networkidle',
        });
        const alertTxt = await getAlertText(page);
        assert.match(alertTxt, /cancelled|denied|error|failed/i, `Expected callback error feedback, got "${alertTxt}"`);
        col.assertClean('auth callback error');
      });
    } finally {
      await ctx.close();
    }
  }

  // ---- F8: Unconfigured / Offline /api/config + Guest Mode Usability ------
  {
    const ctx = await createIsolatedContext(browser);
    await installSupabaseMock(ctx, { cloudEnabled: false });
    const page = await ctx.newPage();
    const col = attachCollectors(page, baseUrl);
    try {
      await check('F8', 'Unconfigured /api/config: /auth renders non-crashing cloud notice with 0 pageerrors', async () => {
        await page.goto(`${baseUrl}/auth`, { waitUntil: 'networkidle' });
        const bodyTxt = await page.locator('body').innerText();
        assert.match(bodyTxt, /not configured|guest|offline|cloud/i);
        col.assertClean('unconfigured auth');
      });

      await check('F8', 'Unconfigured /api/config: attempting Sign In surfaces clear UI feedback without crashing', async () => {
        await (await findEmailInput(page)).fill('test@example.com');
        await (await findPasswordInputs(page)).first().fill('password123');
        await (await findAuthSubmitButton(page, /sign in|log in/i)).click();
        await page.waitForTimeout(150);
        const bodyTxt = await page.locator('body').innerText();
        assert.match(bodyTxt, /not configured|unavailable|guest|offline/i);
        col.assertClean('unconfigured signin click');
      });

      await check('F8', 'Unconfigured /api/config: /dashboard remains usable in Guest mode', async () => {
        await page.goto(`${baseUrl}/dashboard`, { waitUntil: 'networkidle' });
        const bodyTxt = await page.locator('body').innerText();
        assert.match(bodyTxt, /reading/i);
        col.assertClean('unconfigured dashboard');
      });

      await check('F8', 'Unconfigured /api/config: /dashboard/reading/ remains usable in Guest mode', async () => {
        await page.goto(`${baseUrl}/dashboard/reading/`, { waitUntil: 'networkidle' });
        const bodyTxt = await page.locator('body').innerText();
        assert.match(bodyTxt, /overview|sample/i);
        col.assertClean('unconfigured reading');
      });
    } finally {
      await ctx.close();
    }
  }

  {
    const ctx = await createIsolatedContext(browser);
    await installSupabaseMock(ctx, { configOffline: true });
    const page = await ctx.newPage();
    const col = attachCollectors(page, baseUrl);
    const offlineCleanOpts = {
      allowConsoleErrorPatterns: [/ERR_FAILED|Failed to load resource|net::/i],
      allowFailedRequestPatterns: [/\/api\/config(?::|\b)/],
    };
    try {
      await check('F8', 'Offline /api/config (network abort): /auth renders visible UI fallback with 0 runtime errors', async () => {
        col.reset();
        await page.goto(`${baseUrl}/auth`, { waitUntil: 'networkidle' });
        await page.waitForTimeout(200);
        const bodyTxt = (await page.locator('body').innerText()).trim();
        assert.ok(bodyTxt.length > 0, 'Offline /auth must render non-empty visible UI');
        assert.match(
          bodyTxt,
          /not configured|offline|unavailable|cloud.*disabled|guest|local/i,
          `Offline /auth missing visible fallback feedback, got "${bodyTxt.slice(0, 200)}"`
        );
        col.assertClean('offline /auth', offlineCleanOpts);
      });

      await check('F8', 'Offline /api/config: /dashboard remains usable in Guest mode', async () => {
        col.reset();
        await page.goto(`${baseUrl}/dashboard`, { waitUntil: 'networkidle' });
        await page.waitForTimeout(200);
        const txt = await page.locator('body').innerText();
        assert.match(txt, /reading/i);
        col.assertClean('offline /dashboard', offlineCleanOpts);
      });

      await check('F8', 'Offline /api/config: /dashboard/reading/ works locally in Guest mode', async () => {
        col.reset();
        await page.goto(`${baseUrl}/dashboard/reading/`, { waitUntil: 'networkidle' });
        await page.waitForTimeout(200);
        const txt = await page.locator('body').innerText();
        assert.match(txt, /reading|overview|sample/i);
        col.assertClean('offline /dashboard/reading/', offlineCleanOpts);
      });
    } finally {
      await ctx.close();
    }
  }

  {
    const ctx = await createIsolatedContext(browser);
    await installSupabaseMock(ctx, { configServerError: true });
    const page = await ctx.newPage();
    const col = attachCollectors(page, baseUrl);
    const serverErrCleanOpts = {
      allowConsoleErrorPatterns: [/status of 500|Failed to load resource/i],
      allowHttp5xxPatterns: [/\/api\/config$/],
    };
    try {
      await check('F8', 'HTTP 500 /api/config: /auth renders visible UI fallback without crashing', async () => {
        col.reset();
        await page.goto(`${baseUrl}/auth`, { waitUntil: 'networkidle' });
        await page.waitForTimeout(200);
        const bodyTxt = (await page.locator('body').innerText()).trim();
        assert.ok(bodyTxt.length > 0, 'HTTP 500 /auth must render non-empty visible UI');
        assert.match(
          bodyTxt,
          /not configured|offline|unavailable|cloud.*disabled|guest|local/i,
          `HTTP 500 /auth missing visible fallback feedback, got "${bodyTxt.slice(0, 200)}"`
        );
        col.assertClean('500 /auth', serverErrCleanOpts);
      });

      await check('F8', 'HTTP 500 /api/config: /dashboard stays functional in Guest mode without runtime errors', async () => {
        col.reset();
        await page.goto(`${baseUrl}/dashboard`, { waitUntil: 'networkidle' });
        await page.waitForTimeout(200);
        assert.match(await page.locator('body').innerText(), /reading/i);
        col.assertClean('500 /dashboard', serverErrCleanOpts);
      });

      await check('F8', 'HTTP 500 /api/config: /dashboard/reading/ stays functional in Guest mode', async () => {
        col.reset();
        await page.goto(`${baseUrl}/dashboard/reading/`, { waitUntil: 'networkidle' });
        await page.waitForTimeout(200);
        assert.match(await page.locator('body').innerText(), /reading|overview|sample/i);
        col.assertClean('500 /dashboard/reading/', serverErrCleanOpts);
      });
    } finally {
      await ctx.close();
    }
  }

  // ---- F8: Expired / 401 Token Refresh & Failed Refresh Preservation ------
  {
    const ctx = await createIsolatedContext(browser);
    const mock = await installSupabaseMock(ctx, {
      seedUsers: [{ email: 'refresh@example.com', password: 'password123', displayName: 'Refresh User' }],
      simulateExpiredAccessOnce: false,
    });
    const page = await ctx.newPage();
    const col = attachCollectors(page, baseUrl);
    try {
      const u = mock.usersByEmail?.get('refresh@example.com') || [...mock.state.usersById.values()][0];
      const nearExpirySess = {
        ...mock.issueSession(u),
        expires_at: Math.floor(Date.now() / 1000) + 60, // within 5 min window
      };

      await check('F8', 'Near-expiry stored session triggers proactive grant_type=refresh_token on boot', async () => {
        await page.goto(`${baseUrl}/auth`, { waitUntil: 'networkidle' });
        await page.evaluate((s) => localStorage.setItem('rr-auth-session', JSON.stringify(s)), nearExpirySess);
        col.reset();
        mock.resetCalls();
        await page.goto(`${baseUrl}/dashboard`, { waitUntil: 'networkidle' });
        assert.ok(mock.state.refreshCount >= 1, 'Expected proactive refresh on near-expiry session');
        col.assertClean('proactive refresh');
      });

      await check('F8', '401 response on authenticated call triggers refresh retry without losing session', async () => {
        col.reset();
        mock.state.expiredTokenTriggered = false;
        mock.state.simulateExpiredAccessOnce = true;
        const prevRefresh = mock.state.refreshCount;
        await page.goto(`${baseUrl}/auth?mode=account`, { waitUntil: 'networkidle' });
        const nameInput = page.getByLabel(/display name/i).first();
        assert.ok((await nameInput.count()) > 0, 'Display Name input not found for 401 refresh check');
        await nameInput.fill('Refreshed Name');
        const saveBtn = page.getByRole('button', { name: /save|update.*name|update profile/i }).first();
        assert.ok((await saveBtn.count()) > 0, 'Save/Update Profile button not found for 401 refresh check');
        await saveBtn.click();
        await page.waitForTimeout(300);
        assert.ok(mock.state.refreshCount > prevRefresh, 'Expected 401 retry to invoke refresh_token');
        col.assertClean('401 refresh retry', { allowConsoleErrorPatterns: [/status of 401/i] });
      });
    } finally {
      await ctx.close();
    }
  }

  {
    const ctx = await createIsolatedContext(browser);
    const mock = await installSupabaseMock(ctx, {
      seedUsers: [{ email: 'expired@example.com', password: 'password123', displayName: 'Expired User' }],
      failRefresh: true,
    });
    const page = await ctx.newPage();
    const col = attachCollectors(page, baseUrl);
    try {
      const u = [...mock.state.usersById.values()][0];
      const expiredSess = {
        ...mock.issueSession(u),
        expires_at: Math.floor(Date.now() / 1000) - 60,
      };
      await check('F8', 'Failed token refresh clears stale session cleanly while preserving IndexedDB guest data', async () => {
        await page.goto(`${baseUrl}/dashboard/reading/`, { waitUntil: 'networkidle' });
        await seedIndexedDB(page, {
          vocab: [{ id: 'v_keep_1', word: 'resilient', meaning: 'able to recover', createdAt: Date.now() }],
        });
        await page.evaluate((s) => localStorage.setItem('rr-auth-session', JSON.stringify(s)), expiredSess);
        await page.goto(`${baseUrl}/dashboard`, { waitUntil: 'networkidle' });
        const storedSess = await page.evaluate(() => localStorage.getItem('rr-auth-session'));
        assert.equal(storedSess, null, 'Failed refresh must clear stale rr-auth-session');
        const vocab = await readIndexedDBStore(page, 'vocab');
        assert.ok(vocab.some((v) => v.id === 'v_keep_1'), 'IndexedDB local data must survive failed token refresh');
        assert.deepEqual(col.pageErrors, []);
      });
    } finally {
      await ctx.close();
    }
  }

  // ---- F6: Disabled OAuth Providers & Settings Edge Cases ----------------
  {
    const ctx = await createIsolatedContext(browser);
    await installSupabaseMock(ctx, {
      providers: { email: true, google: false, github: false },
    });
    const page = await ctx.newPage();
    const col = attachCollectors(page, baseUrl);
    try {
      await check('F6', 'Disabled Google OAuth provider shows graceful accessible feedback without dead redirect', async () => {
        await page.goto(`${baseUrl}/auth?mode=signin`, { waitUntil: 'networkidle' });
        const btn = page.getByRole('button', { name: /google/i }).first();
        assert.ok((await btn.count()) > 0, 'Google OAuth button should be present');
        await btn.click();
        await page.waitForTimeout(250);
        assert.equal(pathnameOf(page.url()), '/auth', 'Disabled provider must not navigate away to dead URL');
        const txt = (await getAlertText(page)) + ' ' + (await page.locator('body').innerText());
        assert.match(txt, /not enabled|disabled|unavailable|provider|google/i);
        col.assertClean('disabled google oauth', { allowConsoleErrorPatterns: [/400|provider/i] });
      });

      await check('F6', 'Disabled GitHub OAuth provider shows graceful accessible feedback without dead redirect', async () => {
        const btn = page.getByRole('button', { name: /github/i }).first();
        assert.ok((await btn.count()) > 0, 'GitHub OAuth button should be present');
        await btn.click();
        await page.waitForTimeout(250);
        assert.equal(pathnameOf(page.url()), '/auth');
        const txt = (await getAlertText(page)) + ' ' + (await page.locator('body').innerText());
        assert.match(txt, /not enabled|disabled|unavailable|provider|github/i);
      });

      await check('F6', 'Email sign-in form remains enabled when social OAuth providers are disabled', async () => {
        const emailInput = await findEmailInput(page);
        assert.equal(await emailInput.isDisabled(), false);
      });
    } finally {
      await ctx.close();
    }
  }

  {
    const ctx = await createIsolatedContext(browser);
    await installSupabaseMock(ctx, {});
    // Override /auth/v1/settings to return 500
    await ctx.route('**/auth/v1/settings', (route) =>
      route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"unavailable"}' })
    );
    const page = await ctx.newPage();
    const col = attachCollectors(page, baseUrl);
    try {
      await check('F6', '500 from /auth/v1/settings does not crash /auth page', async () => {
        await page.goto(`${baseUrl}/auth`, { waitUntil: 'networkidle' });
        assert.deepEqual(col.pageErrors, []);
      });
    } finally {
      await ctx.close();
    }
  }

  {
    const ctx = await createIsolatedContext(browser);
    await installSupabaseMock(ctx, {});
    const page = await ctx.newPage();
    const col = attachCollectors(page, baseUrl);
    try {
      await check('F6', 'OAuth callback with empty hash handles cleanly without crashing', async () => {
        col.reset();
        await page.goto(`${baseUrl}/auth/callback`, { waitUntil: 'networkidle' });
        col.assertClean('oauth empty hash');
      });
    } finally {
      await ctx.close();
    }
  }

  // ---- F1 & F3: Negative Routing & Input Edge Cases ----------------------
  await check('F1', '/dashboard?tab=reading&ref=cta returns HTTP 200 HTML', async () => {
    const res = await fetch(`${baseUrl}/dashboard?tab=reading&ref=cta`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/html/i);
  });

  await check('F1', '/dashboard/reading/?mode=practice&test=sample returns HTTP 200 HTML', async () => {
    const res = await fetch(`${baseUrl}/dashboard/reading/?mode=practice&test=sample`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/html/i);
  });

  await check('F1', '/auth?mode=register&next=/dashboard/reading/ returns HTTP 200 HTML', async () => {
    const res = await fetch(`${baseUrl}/auth?mode=register&next=/dashboard/reading/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/html/i);
  });

  await check('F1', 'Double-slash path /dashboard// does not return 500', async () => {
    const res = await fetch(`${baseUrl}/dashboard//`);
    assert.ok(res.status < 500, `Unexpected 5xx on double-slash: ${res.status}`);
  });

  await check('F3', 'Unknown nested /dashboard/unknown-module returns HTTP 404 HTML', async () => {
    const res = await fetch(`${baseUrl}/dashboard/unknown-module`);
    assert.equal(res.status, 404);
    assert.match(res.headers.get('content-type') || '', /text\/html/i);
  });

  await check('F3', 'Unknown nested /privacy/extra-path returns HTTP 404 HTML', async () => {
    const res = await fetch(`${baseUrl}/privacy/extra-path`);
    assert.equal(res.status, 404);
  });

  await check('F1', 'Unknown /api/unknown-endpoint returns 404 (never 500)', async () => {
    const res = await fetch(`${baseUrl}/api/unknown-endpoint`);
    assert.equal(res.status, 404);
  });

  await check('F1', 'Path traversal /../../package.json is blocked (403/404, never leaks package.json)', async () => {
    const res = await fetch(`${baseUrl}/../../package.json`);
    assert.ok(res.status === 403 || res.status === 404, `Expected 403/404, got ${res.status}`);
    const body = await res.text();
    assert.doesNotMatch(body, /"reading-room-ielts"/);
  });

  await check('F3', 'Encoded unknown route /missing%20page returns HTTP 404 HTML safely', async () => {
    const res = await fetch(`${baseUrl}/missing%20page`);
    assert.equal(res.status, 404);
    assert.match(res.headers.get('content-type') || '', /text\/html/i);
  });

  {
    const ctx = await createIsolatedContext(browser);
    await installSupabaseMock(ctx, {});
    const page = await ctx.newPage();
    try {
      await check('F3', '404 recovery links (/ and /dashboard) navigate cleanly in real browser', async () => {
        const res = await page.goto(`${baseUrl}/no-such-route`, { waitUntil: 'networkidle' });
        assert.equal(res.status(), 404);
        const homeLink = page.locator('a[href="/"]').first();
        assert.ok((await homeLink.count()) > 0, '404 page missing a[href="/"]');
        const dashLink = page.locator('a[href="/dashboard"]').first();
        assert.ok((await dashLink.count()) > 0, '404 page missing a[href="/dashboard"]');
        await dashLink.click();
        await page.waitForURL('**/dashboard');
        assert.equal(pathnameOf(page.url()), '/dashboard');
      });

      // ---- F2, F4, F7, F9, F10, F11 Boundary & Storage Edges ---------------
      await check('F2', 'Unset localStorage rr-theme defaults to Quiet Luxury #F7F4EE', async () => {
        await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
        const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
        assert.equal(bg, 'rgb(247, 244, 238)');
      });

      await check('F2', 'Invalid localStorage rr-theme value falls back cleanly to Quiet Luxury #F7F4EE', async () => {
        await page.evaluate(() => localStorage.setItem('rr-theme', 'violet-neon'));
        await page.reload({ waitUntil: 'networkidle' });
        const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
        assert.equal(bg, 'rgb(247, 244, 238)');
      });

      await check('F2', 'Optional dark theme (rr-theme=dark) applies html[data-theme="dark"] with zero violet colors', async () => {
        await page.evaluate(() => localStorage.setItem('rr-theme', 'dark'));
        await page.reload({ waitUntil: 'networkidle' });
        const info = await page.evaluate(() => ({
          attr: document.documentElement.getAttribute('data-theme'),
          bg: getComputedStyle(document.body).backgroundColor,
          ink: getComputedStyle(document.body).color,
        }));
        assert.equal(info.attr, 'dark');
        assert.equal(isVioletColorString(info.bg), false);
        assert.equal(isVioletColorString(info.ink), false);
        await page.evaluate(() => localStorage.removeItem('rr-theme'));
      });

      await check('F8', 'Corrupt localStorage rr-auth-session JSON recovers cleanly with 0 console/page errors', async () => {
        const col = attachCollectors(page, baseUrl);
        await page.evaluate(() => localStorage.setItem('rr-auth-session', '{corrupt_json'));
        col.reset();
        await page.goto(`${baseUrl}/dashboard`, { waitUntil: 'networkidle' });
        col.assertClean('corrupt rr-auth-session');
      });

      await check('F8', 'External open-redirect ?next=https://evil.example is ignored on Sign In', async () => {
        const ctx2 = await createIsolatedContext(browser);
        await installSupabaseMock(ctx2, {
          seedUsers: [{ email: 'safe@example.com', password: 'password123', displayName: 'Safe' }],
        });
        const p2 = await ctx2.newPage();
        try {
          await p2.goto(`${baseUrl}/auth?mode=signin&next=${encodeURIComponent('https://evil.example/phish')}`, {
            waitUntil: 'networkidle',
          });
          await (await findEmailInput(p2)).fill('safe@example.com');
          await (await findPasswordInputs(p2)).first().fill('password123');
          await (await findAuthSubmitButton(p2, /sign in|log in/i)).click();
          await p2.waitForTimeout(400);
          assert.ok(p2.url().startsWith(baseUrl), `Open redirect occurred to ${p2.url()}`);
        } finally {
          await ctx2.close();
        }
      });

      await check('F4', 'robots.txt allows crawling public site (no Disallow: /)', async () => {
        const txt = await (await fetch(`${baseUrl}/robots.txt`)).text();
        assert.doesNotMatch(txt, /^Disallow:\s*\/\s*$/im);
      });

      await check('F4', 'sitemap.xml <loc> entries are valid URLs without undefined/null', async () => {
        const xml = await (await fetch(`${baseUrl}/sitemap.xml`)).text();
        assert.doesNotMatch(xml, /undefined|null/i);
        assert.match(xml, /<loc>https?:\/\/[^<]+<\/loc>/i);
      });

      await check('F9', 'Landing page at narrow 320x640 edge viewport has zero horizontal overflow', async () => {
        await page.setViewportSize({ width: 320, height: 640 });
        await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
        await assertNoHorizontalOverflow(page, '/ @320x640');
        await page.setViewportSize({ width: 1440, height: 900 });
      });

      await check('F10', 'Dashboard placeholder modules (Listening, Writing, Speaking) are marked coming-soon / non-active', async () => {
        await page.goto(`${baseUrl}/dashboard`, { waitUntil: 'networkidle' });
        const txt = await page.locator('body').innerText();
        assert.match(txt, /listening/i);
        assert.match(txt, /writing/i);
        assert.match(txt, /speaking/i);
        assert.match(txt, /coming soon|placeholder|in progress|soon/i);
      });

      await check('F11', 'Reading workspace handles empty IndexedDB state cleanly with 0 console/page errors', async () => {
        const col = attachCollectors(page, baseUrl);
        col.reset();
        await page.goto(`${baseUrl}/dashboard/reading/`, { waitUntil: 'networkidle' });
        col.assertClean('reading empty IndexedDB');
      });

      await check('F11', 'Reading workspace handles unknown hash #unknown-tab cleanly on hashchange and cold load with 0 console/page errors', async () => {
        const col = attachCollectors(page, baseUrl);
        if (pathnameOf(page.url()) !== '/dashboard/reading/') {
          await page.goto(`${baseUrl}/dashboard/reading/`, { waitUntil: 'networkidle' });
        }
        col.reset();
        await page.evaluate(() => {
          window.location.hash = '#unknown-tab';
        });
        await page.waitForTimeout(150);
        col.assertClean('reading unknown hash (hashchange)');

        col.reset();
        await page.goto('about:blank');
        await page.goto(`${baseUrl}/dashboard/reading/#unknown-tab`, { waitUntil: 'networkidle' });
        await page.waitForTimeout(100);
        col.assertClean('reading unknown hash (cold load)');
      });

      await check('F7', '/auth?mode=account when signed out does not crash and shows Sign In view', async () => {
        const col = attachCollectors(page, baseUrl);
        await page.evaluate(() => localStorage.removeItem('rr-auth-session'));
        col.reset();
        await page.goto(`${baseUrl}/auth?mode=account`, { waitUntil: 'networkidle' });
        col.assertClean('signed-out /auth?mode=account');
        const txt = await page.locator('body').innerText();
        assert.match(txt, /sign in|log in/i);
      });
    } finally {
      await ctx.close();
    }
  }

  return { tier: 2, name: 'Tier 2 — Validation, Boundaries & Error Handling', results };
}
