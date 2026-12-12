import assert from 'node:assert/strict';
import {
  attachCollectors,
  createIsolatedContext,
  createSuiteRunner,
  getAlertText,
  gotoOk,
  installSupabaseMock,
  pathnameOf,
  readIndexedDBStore,
  seedIndexedDB,
} from './lib/harness.mjs';

async function fillPasswordFields(page, value) {
  const pwInputs = page.locator('input[type="password"]');
  const count = await pwInputs.count();
  assert.ok(count >= 1, 'Expected at least 1 password input');
  for (let i = 0; i < count; i++) {
    if (await pwInputs.nth(i).isVisible()) {
      await pwInputs.nth(i).fill(value);
    }
  }
}

export async function run({ baseUrl, browser }) {
  const { check, results } = createSuiteRunner(3, 'Tier 3 — Auth, OAuth, Account & Guest-to-Cloud Flows');

  // 1. Sign In -> /dashboard
  await check('F5', 'Flow 1: Sign In with valid credentials navigates to /dashboard and displays user', async () => {
    const ctx = await createIsolatedContext(browser);
    const mock = await installSupabaseMock(ctx, {
      seedUsers: [{ email: 'alice@example.com', password: 'password123', displayName: 'Alice Reader' }],
    });
    const page = await ctx.newPage();
    const col = attachCollectors(page, baseUrl);
    try {
      await gotoOk(page, `${baseUrl}/auth?mode=signin`);
      await page.locator('input[type="email"], input[name*="email" i]').first().fill('alice@example.com');
      await page.locator('input[type="password"]').first().fill('password123');
      await page.locator('form button[type="submit"], form button').filter({ hasText: /sign in|log in/i }).first().click();
      await page.waitForURL('**/dashboard*', { timeout: 5000 });
      assert.equal(pathnameOf(page.url()), '/dashboard');
      const tokenCalls = mock.getCalls('POST', '/auth/v1/token');
      assert.equal(tokenCalls.length, 1);
      const bodyTxt = await page.locator('body').innerText();
      assert.match(bodyTxt, /Alice Reader|alice@example\.com/i);
      const sess = await page.evaluate(() => JSON.parse(localStorage.getItem('rr-auth-session') || 'null'));
      assert.ok(sess?.access_token, 'Expected rr-auth-session in localStorage');
      col.assertClean('Flow 1 Sign In');
    } finally {
      await ctx.close();
    }
  });

  // 2. Register -> /dashboard
  await check('F5', 'Flow 2: Register new account creates user and navigates to /dashboard', async () => {
    const ctx = await createIsolatedContext(browser);
    const mock = await installSupabaseMock(ctx, {});
    const page = await ctx.newPage();
    const col = attachCollectors(page, baseUrl);
    try {
      await gotoOk(page, `${baseUrl}/auth?mode=register`);
      const regTab = page.getByRole('tab', { name: /register|sign up|create account/i }).or(page.getByRole('button', { name: /register|sign up|create account/i })).first();
      if ((await regTab.count()) > 0 && (await regTab.isVisible())) await regTab.click();
      const nameInput = page.getByLabel(/display name|name/i).first();
      if ((await nameInput.count()) > 0 && (await nameInput.isVisible())) await nameInput.fill('Bob Scholar');
      await page.locator('input[type="email"], input[name*="email" i]').first().fill('bob@example.com');
      await fillPasswordFields(page, 'securePass123');
      await page.locator('form button[type="submit"], form button').filter({ hasText: /create account|register|sign up/i }).first().click();
      await page.waitForURL('**/dashboard*', { timeout: 5000 });
      assert.equal(pathnameOf(page.url()), '/dashboard');
      assert.equal(mock.getCalls('POST', '/auth/v1/signup').length, 1);
      assert.ok(mock.state.usersByEmail.has('bob@example.com'));
      col.assertClean('Flow 2 Register');
    } finally {
      await ctx.close();
    }
  });

  // 3. Forgot Password -> /auth/v1/recover + banner
  await check('F5', 'Flow 3: Forgot Password submits POST /auth/v1/recover and renders success banner', async () => {
    const ctx = await createIsolatedContext(browser);
    const mock = await installSupabaseMock(ctx, {
      seedUsers: [{ email: 'carol@example.com', password: 'password123', displayName: 'Carol' }],
    });
    const page = await ctx.newPage();
    const col = attachCollectors(page, baseUrl);
    try {
      await gotoOk(page, `${baseUrl}/auth?mode=forgot`);
      const forgotBtn = page.getByRole('button', { name: /forgot/i }).or(page.getByRole('link', { name: /forgot/i })).first();
      if ((await forgotBtn.count()) > 0 && (await forgotBtn.isVisible())) await forgotBtn.click();
      await page.locator('input[type="email"], input[name*="email" i]').first().fill('carol@example.com');
      await page.locator('form button[type="submit"], form button').filter({ hasText: /send|reset|recover/i }).first().click();
      await page.waitForTimeout(250);
      const recoverCalls = mock.getCalls('POST', '/auth/v1/recover');
      assert.equal(recoverCalls.length, 1);
      assert.equal(recoverCalls[0].body.email, 'carol@example.com');
      const alertTxt = await getAlertText(page);
      assert.match(alertTxt, /sent|check|email|reset|success/i, `Expected accessible success banner, got "${alertTxt}"`);
      col.assertClean('Flow 3 Forgot Password');
    } finally {
      await ctx.close();
    }
  });

  // 4. Recovery Callback -> Reset Password view -> PUT /auth/v1/user
  await check('F5', 'Flow 4: Recovery URL callback renders Reset Password and updates password via PUT /auth/v1/user', async () => {
    const ctx = await createIsolatedContext(browser);
    const mock = await installSupabaseMock(ctx, {
      seedUsers: [{ email: 'dave@example.com', password: 'oldPassword1', displayName: 'Dave' }],
    });
    const page = await ctx.newPage();
    const col = attachCollectors(page, baseUrl);
    try {
      await page.goto(`${baseUrl}/auth/reset#access_token=recovery_tok_1&refresh_token=recovery_ref_1&type=recovery`, {
        waitUntil: 'networkidle',
      });
      await fillPasswordFields(page, 'newStrongPass99');
      await page.locator('form button[type="submit"], form button').filter({ hasText: /update|save|reset/i }).first().click();
      await page.waitForTimeout(300);
      const putCalls = mock.getCalls('PUT', '/auth/v1/user');
      assert.ok(putCalls.length >= 1, 'Expected PUT /auth/v1/user for password reset');
      assert.equal(putCalls[0].body.password, 'newStrongPass99');
      assert.equal(page.url().includes('access_token='), false, 'URL hash access_token must be stripped');
      const txt = (await getAlertText(page)) + ' ' + (await page.locator('body').innerText());
      assert.match(txt, /updated|success|password|dashboard/i);
      col.assertClean('Flow 4 Recovery Reset');
    } finally {
      await ctx.close();
    }
  });

  // 5. OAuth Google trigger & callback
  await check('F6', 'Flow 5: Google OAuth authorize redirect -> callback hydration -> /dashboard + hash stripped', async () => {
    const ctx = await createIsolatedContext(browser);
    const mock = await installSupabaseMock(ctx, {});
    const page = await ctx.newPage();
    const col = attachCollectors(page, baseUrl);
    try {
      await gotoOk(page, `${baseUrl}/auth?mode=signin`);
      const googleBtn = page.getByRole('button', { name: /google/i }).first();
      assert.ok((await googleBtn.count()) > 0, 'Google OAuth button missing');
      await googleBtn.click();
      await page.waitForURL('**/dashboard*', { timeout: 6000 });
      assert.equal(pathnameOf(page.url()), '/dashboard');
      assert.equal(page.url().includes('access_token='), false, 'OAuth hash token must be stripped from URL');
      assert.ok(mock.getCalls('GET', '/auth/v1/authorize').length >= 1);
      assert.match(await page.locator('body').innerText(), /Google Learner|google-learner@example\.com/i);
      col.assertClean('Flow 5 Google OAuth');
    } finally {
      await ctx.close();
    }
  });

  // 6. OAuth GitHub trigger & callback
  await check('F6', 'Flow 6: GitHub OAuth authorize redirect -> callback hydration -> /dashboard', async () => {
    const ctx = await createIsolatedContext(browser);
    const mock = await installSupabaseMock(ctx, {});
    const page = await ctx.newPage();
    const col = attachCollectors(page, baseUrl);
    try {
      await gotoOk(page, `${baseUrl}/auth?mode=signin`);
      const ghBtn = page.getByRole('button', { name: /github/i }).first();
      assert.ok((await ghBtn.count()) > 0, 'GitHub OAuth button missing');
      await ghBtn.click();
      await page.waitForURL('**/dashboard*', { timeout: 6000 });
      assert.equal(pathnameOf(page.url()), '/dashboard');
      assert.ok(mock.getCalls('GET', '/auth/v1/authorize').some((c) => c.search.includes('github')));
      assert.match(await page.locator('body').innerText(), /Github Learner|github-learner@example\.com/i);
      col.assertClean('Flow 6 GitHub OAuth');
    } finally {
      await ctx.close();
    }
  });

  // 7. Account Settings: View email & Update display name
  await check('F7', 'Flow 7: Account Settings displays email and updates display name via PUT /auth/v1/user & PATCH /rest/v1/profiles', async () => {
    const ctx = await createIsolatedContext(browser);
    const mock = await installSupabaseMock(ctx, {
      seedUsers: [{ email: 'eve@example.com', password: 'password123', displayName: 'Eve Initial' }],
    });
    const page = await ctx.newPage();
    const col = attachCollectors(page, baseUrl);
    try {
      const u = [...mock.state.usersById.values()][0];
      const sess = mock.issueSession(u);
      await gotoOk(page, `${baseUrl}/auth`);
      await page.evaluate((s) => localStorage.setItem('rr-auth-session', JSON.stringify(s)), sess);
      await gotoOk(page, `${baseUrl}/auth?mode=account`);
      col.reset();
      assert.match(await page.locator('body').innerText(), /eve@example\.com/i);

      const nameInput = page.getByLabel(/display name/i).first();
      await nameInput.fill('Eve Updated');
      await page.getByRole('button', { name: /save|update.*name|update profile/i }).first().click();
      await page.waitForTimeout(300);

      const userPut = mock.getCalls('PUT', '/auth/v1/user');
      const profPatch = mock.getCalls('PATCH', '/rest/v1/profiles');
      assert.ok(userPut.length >= 1 || profPatch.length >= 1, 'Expected PUT /auth/v1/user or PATCH /rest/v1/profiles');
      assert.equal(mock.state.profiles.get(u.id).display_name, 'Eve Updated');

      await page.reload({ waitUntil: 'networkidle' });
      assert.equal(await page.getByLabel(/display name/i).first().inputValue(), 'Eve Updated');
      col.assertClean('Flow 7 Update Profile');
    } finally {
      await ctx.close();
    }
  });

  // 8. Account Settings: Change password & re-authenticate
  await check('F7', 'Flow 8: Account Settings changes password via PUT /auth/v1/user and new password works', async () => {
    const ctx = await createIsolatedContext(browser);
    const mock = await installSupabaseMock(ctx, {
      seedUsers: [{ email: 'frank@example.com', password: 'oldPassword1', displayName: 'Frank' }],
    });
    const page = await ctx.newPage();
    const col = attachCollectors(page, baseUrl);
    try {
      const u = [...mock.state.usersById.values()][0];
      const sess = mock.issueSession(u);
      await gotoOk(page, `${baseUrl}/auth`);
      await page.evaluate((s) => localStorage.setItem('rr-auth-session', JSON.stringify(s)), sess);
      await gotoOk(page, `${baseUrl}/auth?mode=account`);
      col.reset();

      await fillPasswordFields(page, 'frankNewPass77');
      await page.getByRole('button', { name: /change password|update password/i }).first().click();
      await page.waitForTimeout(300);

      const putCalls = mock.getCalls('PUT', '/auth/v1/user').filter((c) => c.body?.password);
      assert.equal(putCalls.length, 1);
      assert.equal(putCalls[0].body.password, 'frankNewPass77');
      assert.equal(u.password, 'frankNewPass77');
      col.assertClean('Flow 8 Change Password');
    } finally {
      await ctx.close();
    }
  });

  // 9. Account Settings: View sync status & trigger Sync Now
  await check('F7', 'Flow 9: Account Settings displays sync status and Sync Now pushes/pulls via PostgREST', async () => {
    const ctx = await createIsolatedContext(browser);
    const mock = await installSupabaseMock(ctx, {
      seedUsers: [{ email: 'grace@example.com', password: 'password123', displayName: 'Grace' }],
    });
    const page = await ctx.newPage();
    const col = attachCollectors(page, baseUrl);
    try {
      const u = [...mock.state.usersById.values()][0];
      const sess = mock.issueSession(u);
      await gotoOk(page, `${baseUrl}/auth`);
      await page.evaluate((s) => localStorage.setItem('rr-auth-session', JSON.stringify(s)), sess);
      await gotoOk(page, `${baseUrl}/auth?mode=account`);
      col.reset();
      mock.resetCalls();

      const syncBtn = page.getByRole('button', { name: /sync now/i }).first();
      assert.ok((await syncBtn.count()) > 0, 'Sync Now button missing in Account view');
      await syncBtn.click();
      await page.waitForTimeout(350);

      const restCalls = mock.getCalls(null, '/rest/v1/');
      assert.ok(restCalls.length >= 1, 'Expected PostgREST /rest/v1/* calls on Sync Now');
      const bodyTxt = await page.locator('body').innerText();
      assert.match(bodyTxt, /synced|sync/i);
      col.assertClean('Flow 9 Sync Now');
    } finally {
      await ctx.close();
    }
  });

  // 10. Dashboard Account Modal / Profile -> Sign Out
  await check('F7', 'Flow 10: Signed-in user opens Account modal/view from /dashboard and signs out cleanly', async () => {
    const ctx = await createIsolatedContext(browser);
    const mock = await installSupabaseMock(ctx, {
      seedUsers: [{ email: 'henry@example.com', password: 'password123', displayName: 'Henry' }],
    });
    const page = await ctx.newPage();
    const col = attachCollectors(page, baseUrl);
    try {
      const u = [...mock.state.usersById.values()][0];
      const sess = mock.issueSession(u);
      await page.goto(`${baseUrl}/dashboard`, { waitUntil: 'networkidle' });
      await page.evaluate((s) => localStorage.setItem('rr-auth-session', JSON.stringify(s)), sess);
      await page.goto(`${baseUrl}/dashboard`, { waitUntil: 'networkidle' });
      col.reset();

      const acctTrigger = page
        .getByRole('button', { name: /henry|account|profile/i })
        .or(page.getByRole('link', { name: /henry|account|profile/i }))
        .first();
      assert.ok((await acctTrigger.count()) > 0, 'Dashboard should expose Account/Profile trigger');
      await acctTrigger.click();
      await page.waitForTimeout(250);

      const signOutBtn = page.getByRole('button', { name: /sign out|log out/i }).first();
      assert.ok((await signOutBtn.count()) > 0, 'Sign Out button should be accessible');
      await signOutBtn.click();
      await page.waitForTimeout(300);

      const stored = await page.evaluate(() => localStorage.getItem('rr-auth-session'));
      assert.equal(stored, null, 'Sign out must clear rr-auth-session');
      assert.ok(mock.getCalls('POST', '/auth/v1/logout').length >= 1);
      col.assertClean('Flow 10 Sign Out');
    } finally {
      await ctx.close();
    }
  });

  // 11. Guest-to-Cloud flow: create local IndexedDB guest data -> Sign In -> cloud push -> /dashboard & /dashboard/reading/
  await check('F8', 'Flow 11: Guest IndexedDB data pushes to cloud on Sign In and Reading workspace stays accessible', async () => {
    const ctx = await createIsolatedContext(browser);
    const mock = await installSupabaseMock(ctx, {
      seedUsers: [{ email: 'guest2cloud@example.com', password: 'password123', displayName: 'Cloud Learner' }],
    });
    const page = await ctx.newPage();
    const col = attachCollectors(page, baseUrl);
    try {
      // 1) Visit Reading workspace as Guest and create local IndexedDB records
      await page.goto(`${baseUrl}/dashboard/reading/`, { waitUntil: 'networkidle' });
      await seedIndexedDB(page, {
        tests: [
          {
            id: 'guest_test_1',
            title: 'Guest Custom Passage',
            kind: 'academic',
            totalQuestions: 10,
            parts: [{ part: 1, title: 'Part 1', text: 'Sample text', groups: [] }],
            createdAt: Date.now(),
          },
        ],
        vocab: [
          {
            id: 'v_guest_1',
            word: 'ubiquitous',
            meaning: 'present everywhere',
            createdAt: Date.now(),
          },
        ],
      });

      // 2) Navigate to /auth and sign in
      await gotoOk(page, `${baseUrl}/auth?mode=signin`);
      await page.locator('input[type="email"], input[name*="email" i]').first().fill('guest2cloud@example.com');
      await page.locator('input[type="password"]').first().fill('password123');
      await page.locator('form button[type="submit"], form button').filter({ hasText: /sign in|log in/i }).first().click();

      await page.waitForURL('**/dashboard*', { timeout: 6000 });
      await page.waitForTimeout(400);

      // Assert cloud push occurred to BOTH PostgREST /rest/v1/tests AND /rest/v1/user_items
      const pushedTests = mock.getCalls('POST', '/rest/v1/tests');
      const pushedItems = mock.getCalls('POST', '/rest/v1/user_items');
      assert.ok(
        pushedTests.length >= 1 && mock.state.tests.length >= 1,
        `Expected local guest test (guest_test_1) to push to /rest/v1/tests on sign-in (calls=${pushedTests.length}, stored=${mock.state.tests.length})`
      );
      assert.ok(
        pushedItems.length >= 1 && mock.state.userItems.size >= 1,
        `Expected local guest vocab (v_guest_1) to push to /rest/v1/user_items on sign-in (calls=${pushedItems.length}, stored=${mock.state.userItems.size})`
      );

      // 3) Navigate into /dashboard/reading/ and confirm data + zero errors
      await page.goto(`${baseUrl}/dashboard/reading/`, { waitUntil: 'networkidle' });
      const localVocab = await readIndexedDBStore(page, 'vocab');
      assert.ok(localVocab.some((v) => v.id === 'v_guest_1'), 'Guest vocab must remain accessible in IndexedDB');
      col.assertClean('Flow 11 Guest-to-Cloud');
    } finally {
      await ctx.close();
    }
  });

  // 12. /login?next=/dashboard/reading/ alias honors safe internal redirect
  await check('F8', 'Flow 12: /login?next=/dashboard/reading/ routes signed-in user directly to /dashboard/reading/', async () => {
    const ctx = await createIsolatedContext(browser);
    await installSupabaseMock(ctx, {
      seedUsers: [{ email: 'nextuser@example.com', password: 'password123', displayName: 'Next User' }],
    });
    const page = await ctx.newPage();
    const col = attachCollectors(page, baseUrl);
    try {
      await page.goto(`${baseUrl}/login?next=${encodeURIComponent('/dashboard/reading/')}`, { waitUntil: 'networkidle' });
      await page.locator('input[type="email"], input[name*="email" i]').first().fill('nextuser@example.com');
      await page.locator('input[type="password"]').first().fill('password123');
      await page.locator('form button[type="submit"], form button').filter({ hasText: /sign in|log in/i }).first().click();
      await page.waitForURL('**/dashboard/reading/**', { timeout: 6000 });
      assert.equal(pathnameOf(page.url()), '/dashboard/reading/');
      col.assertClean('Flow 12 Login next redirect');
    } finally {
      await ctx.close();
    }
  });

  return { tier: 3, name: 'Tier 3 — Auth, OAuth, Account & Guest-to-Cloud Flows', results };
}
