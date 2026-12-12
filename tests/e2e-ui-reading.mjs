import assert from 'node:assert/strict';
import {
  assertNoHorizontalOverflow,
  assertQuietLuxuryComputed,
  attachCollectors,
  createIsolatedContext,
  createSuiteRunner,
  gotoOk,
  inspectQuietLuxuryComputed,
  installSupabaseMock,
  pathnameOf,
  readIndexedDBStore,
} from './lib/harness.mjs';

const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
];

async function checkPageQuality(page, label) {
  await assertNoHorizontalOverflow(page, label);
  const ql = await inspectQuietLuxuryComputed(page);
  assertQuietLuxuryComputed(ql, label);
  const brokenImgs = await page.evaluate(() =>
    [...document.querySelectorAll('img')]
      .filter((img) => !img.complete || img.naturalWidth === 0)
      .map((img) => img.src)
  );
  assert.deepEqual(brokenImgs, [], `${label}: broken images: ${brokenImgs.join(', ')}`);
}

export async function run({ baseUrl, browser }) {
  const { check, results } = createSuiteRunner(4, 'Tier 4 — Real-World UI, Responsive & Reading Regression');

  // Scenario 1: First-time visitor on /, Quiet Luxury on desktop & mobile, CTAs -> /dashboard Guest
  await check('F9', 'Scenario 1: Landing page (/) renders Quiet Luxury on desktop & mobile and guides to /auth and /dashboard', async () => {
    const ctx = await createIsolatedContext(browser, { viewport: { width: 1440, height: 900 } });
    await installSupabaseMock(ctx, {});
    const page = await ctx.newPage();
    const col = attachCollectors(page, baseUrl);
    try {
      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
        await checkPageQuality(page, `/ (${vp.name})`);
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });

      // Check Sign In, Register, and Dashboard CTAs exist
      const linksAndButtons = await page.locator('a, button').allInnerTexts();
      const joined = linksAndButtons.join(' | ');
      assert.match(joined, /sign in|log in/i, 'Landing page missing Sign In CTA');
      assert.match(joined, /register|sign up|create account|get started/i, 'Landing page missing Register CTA');
      assert.match(joined, /dashboard|guest|try|open/i, 'Landing page missing Guest/Dashboard CTA');

      const dashCta = page.locator('a[href="/dashboard"], a[href^="/dashboard"]').first();
      assert.ok((await dashCta.count()) > 0, 'Landing page missing link to /dashboard');
      await dashCta.click();
      await page.waitForURL('**/dashboard*', { timeout: 5000 });
      assert.equal(pathnameOf(page.url()), '/dashboard');
      col.assertClean('Scenario 1 Landing');
    } finally {
      await ctx.close();
    }
  });

  // Scenario 2: Dashboard Hub inspection & navigation -> /dashboard/reading/ + toggleable sidebar nav
  await check('F10', 'Scenario 2: Dashboard (/dashboard) shows active Reading + placeholders, navigates to /dashboard/reading/ with toggleable sidebar', async () => {
    const ctx = await createIsolatedContext(browser, { viewport: { width: 1440, height: 900 } });
    await installSupabaseMock(ctx, {});
    const page = await ctx.newPage();
    const col = attachCollectors(page, baseUrl);
    try {
      await gotoOk(page, `${baseUrl}/dashboard`);
      await checkPageQuality(page, '/dashboard (desktop)');

      const bodyTxt = await page.locator('body').innerText();
      assert.match(bodyTxt, /\bReading\b/);
      assert.match(bodyTxt, /\bListening\b/);
      assert.match(bodyTxt, /\bWriting\b/);
      assert.match(bodyTxt, /\bSpeaking\b/);
      assert.match(bodyTxt, /coming soon|placeholder|soon/i);

      const readingTrigger = page
        .locator('a[href*="/dashboard/reading"]')
        .or(page.getByRole('link', { name: /reading/i }))
        .or(page.getByRole('button', { name: /open reading|enter reading|start reading/i }))
        .first();
      assert.ok((await readingTrigger.count()) > 0, 'Dashboard missing active Reading link/button');
      await readingTrigger.click();
      await page.waitForURL('**/dashboard/reading/**', { timeout: 5000 });
      assert.equal(pathnameOf(page.url()), '/dashboard/reading/');

      await checkPageQuality(page, '/dashboard/reading/ (desktop)');

      // Verify section sidebar nav + Dashboard back link + toggle button
      const backDash = page.locator('a[href="/dashboard"]').first();
      assert.ok((await backDash.count()) > 0, 'Reading sidebar missing link back to /dashboard');

      const toggleBtn = page.getByRole('button', { name: /menu|sidebar|nav|toggle/i }).first();
      assert.ok((await toggleBtn.count()) > 0, 'Reading workspace missing sidebar toggle button');

      const getSidebarSnapshot = async () =>
        page.evaluate(() => {
          const sb = document.querySelector('aside, [data-sidebar], .sidebar, .rr-sidebar');
          if (!sb) return null;
          const cs = getComputedStyle(sb);
          const rect = sb.getBoundingClientRect();
          return {
            hidden: sb.hidden,
            ariaHidden: sb.getAttribute('aria-hidden'),
            className: sb.className,
            dataCollapsed: sb.getAttribute('data-collapsed'),
            display: cs.display,
            visibility: cs.visibility,
            transform: cs.transform,
            width: Math.round(rect.width),
            height: Math.round(rect.height),
            left: Math.round(rect.left),
            visible: cs.display !== 'none' && cs.visibility !== 'hidden' && rect.width > 0 && rect.height > 0 && rect.right > 0,
          };
        });

      const beforeExpanded = await toggleBtn.getAttribute('aria-expanded');
      const beforeSidebar = await getSidebarSnapshot();
      assert.ok(beforeSidebar, 'Reading sidebar element (<aside> / .sidebar) not found');

      await toggleBtn.click();
      await page.waitForTimeout(200);

      const afterExpanded = await toggleBtn.getAttribute('aria-expanded');
      const afterSidebar = await getSidebarSnapshot();
      assert.ok(afterSidebar, 'Reading sidebar element disappeared unexpectedly');

      const ariaToggled = beforeExpanded !== null && afterExpanded !== null && beforeExpanded !== afterExpanded;
      if (beforeExpanded !== null || afterExpanded !== null) {
        assert.ok(
          ariaToggled,
          `Sidebar toggle button aria-expanded did not toggle (before=${beforeExpanded}, after=${afterExpanded})`
        );
      }

      const sidebarStateChanged =
        beforeSidebar.hidden !== afterSidebar.hidden ||
        beforeSidebar.ariaHidden !== afterSidebar.ariaHidden ||
        beforeSidebar.className !== afterSidebar.className ||
        beforeSidebar.dataCollapsed !== afterSidebar.dataCollapsed ||
        beforeSidebar.display !== afterSidebar.display ||
        beforeSidebar.visibility !== afterSidebar.visibility ||
        beforeSidebar.transform !== afterSidebar.transform ||
        beforeSidebar.width !== afterSidebar.width ||
        beforeSidebar.left !== afterSidebar.left ||
        beforeSidebar.visible !== afterSidebar.visible;

      assert.ok(
        ariaToggled || sidebarStateChanged,
        'Sidebar toggle button click produced no observable aria-expanded or sidebar state/visibility/layout change'
      );
      assert.ok(
        sidebarStateChanged,
        `Sidebar element visual/DOM state did not change after clicking toggle (before=${JSON.stringify(beforeSidebar)}, after=${JSON.stringify(afterSidebar)})`
      );

      // Restore sidebar if collapsed
      if (afterExpanded === 'false' || !afterSidebar.visible) {
        await toggleBtn.click();
        await page.waitForTimeout(150);
      }

      col.assertClean('Scenario 2 Dashboard->Reading');
    } finally {
      await ctx.close();
    }
  });

  // Scenario 3: Reading Room smoke test (sample_vertical_forests, tabs, practice answers, finish/review, reload IndexedDB persistence)
  await check('F11', 'Scenario 3: Reading Room sample passage, section sidebar tab switching, practice completion & IndexedDB reload persistence', async () => {
    const ctx = await createIsolatedContext(browser, { viewport: { width: 1440, height: 900 } });
    await installSupabaseMock(ctx, {});
    const page = await ctx.newPage();
    const col = attachCollectors(page, baseUrl);
    try {
      await gotoOk(page, `${baseUrl}/dashboard/reading/`);

      // Verify switching tabs via section sidebar nav
      const navContainer = page.locator('aside, nav').first();
      for (const tabLabel of ['Library', 'Vocabulary', 'Drills & Mistakes', 'Analytics', 'AI & Settings', 'Overview']) {
        const tab = navContainer
          .getByRole('button', { name: new RegExp(tabLabel, 'i') })
          .or(navContainer.getByRole('link', { name: new RegExp(tabLabel, 'i') }))
          .or(page.getByRole('button', { name: new RegExp(tabLabel, 'i') }))
          .first();
        assert.ok((await tab.count()) > 0, `Sidebar tab "${tabLabel}" not found`);
        await tab.click();
        await page.waitForTimeout(100);
      }

      // Open sample passage in Practice mode
      const sampleBtn = page.getByRole('button', { name: /sample/i }).first();
      assert.ok((await sampleBtn.count()) > 0, 'Sample passage trigger button missing');
      await sampleBtn.click();
      await page.waitForTimeout(300);

      // Verify Quiet Luxury palette & layout inside open #exam-root Practice mode
      await checkPageQuality(page, '/dashboard/reading/ (practice #exam-root)');

      // Answer Q1 (TRUE) & Q8 (acoustic)
      const trueRadio = page.getByRole('radio', { name: 'TRUE' }).first();
      assert.ok((await trueRadio.count()) > 0, 'Q1 TRUE radio input missing in #exam-root');
      await trueRadio.check();

      const q8Input = page.locator('#q-anchor-8, input[placeholder="8"]').first();
      assert.ok((await q8Input.count()) > 0, 'Q8 text input (#q-anchor-8) missing in #exam-root');
      await q8Input.fill('acoustic');

      // Finish & submit test
      const finishBtn = page.getByRole('button', { name: /finish test/i }).first();
      assert.ok((await finishBtn.count()) > 0, 'Finish Test button missing in Practice mode');
      await finishBtn.click();

      const submitBtn = page.getByRole('dialog').getByRole('button', { name: /submit test/i }).first();
      assert.ok((await submitBtn.count()) > 0, 'Submit test confirmation button missing in Finish dialog');
      await submitBtn.click();
      await page.waitForTimeout(300);

      const reviewTxt = await page.locator('body').innerText();
      assert.match(reviewTxt, /Score:/i, 'Expected Score: in review strip');
      assert.match(reviewTxt, /Band/i, 'Expected Band score in review strip');

      // Reload & verify IndexedDB persistence
      await page.reload({ waitUntil: 'networkidle' });
      const testsStore = await readIndexedDBStore(page, 'tests');
      const attemptsStore = await readIndexedDBStore(page, 'attempts');
      assert.ok(
        testsStore.some((t) => t.id === 'sample_vertical_forests'),
        'sample_vertical_forests must persist in IndexedDB tests store across reload'
      );
      assert.ok(attemptsStore.length >= 1, 'Submitted attempt must persist in IndexedDB attempts store across reload');
      assert.match(await page.locator('body').innerText(), /Vertical Forests/i, 'Saved passage should remain visible in UI after reload');

      col.assertClean('Scenario 3 Reading Smoke');
    } finally {
      await ctx.close();
    }
  });

  // Scenario 4: Legal (/privacy, /terms) & 404 across desktop & mobile
  await check('F3', 'Scenario 4: /privacy, /terms, and 404 render Quiet Luxury cleanly on desktop & mobile with recovery links', async () => {
    const ctx = await createIsolatedContext(browser, { viewport: { width: 1440, height: 900 } });
    await installSupabaseMock(ctx, {});
    const page = await ctx.newPage();
    const col = attachCollectors(page, baseUrl);
    try {
      for (const route of ['/privacy', '/terms']) {
        for (const vp of VIEWPORTS) {
          await page.setViewportSize({ width: vp.width, height: vp.height });
          await page.goto(`${baseUrl}${route}`, { waitUntil: 'networkidle' });
          await checkPageQuality(page, `${route} (${vp.name})`);
        }
      }

      await page.goto(`${baseUrl}/privacy`, { waitUntil: 'networkidle' });
      const privTxt = await page.locator('body').innerText();
      assert.match(privTxt, /indexeddb/i);
      assert.match(privTxt, /supabase/i);
      col.assertClean('Scenario 4 Legal');

      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        const res = await page.goto(`${baseUrl}/nonexistent-404-check`, { waitUntil: 'networkidle' });
        assert.equal(res.status(), 404);
        await checkPageQuality(page, `404 (${vp.name})`);
        assert.ok((await page.locator('a[href="/"]').count()) > 0, '404 missing link to /');
        assert.ok((await page.locator('a[href="/dashboard"]').count()) > 0, '404 missing link to /dashboard');
      }

      col.assertClean('Scenario 4 Legal & 404', { allowConsoleErrorPatterns: [/status of 404/i] });
    } finally {
      await ctx.close();
    }
  });

  // Scenario 5: Guest creates local data -> signs in -> cloud push -> returns to /dashboard/reading/
  await check('F8', 'Scenario 5: Guest creates local passage -> /auth Sign In -> cloud push -> returns cleanly to /dashboard/reading/', async () => {
    const ctx = await createIsolatedContext(browser, { viewport: { width: 1440, height: 900 } });
    const mock = await installSupabaseMock(ctx, {
      seedUsers: [{ email: 's5@example.com', password: 'password123', displayName: 'Scenario Five' }],
    });
    const page = await ctx.newPage();
    const col = attachCollectors(page, baseUrl);
    try {
      await gotoOk(page, `${baseUrl}/dashboard/reading/`);
      const sampleBtn = page.getByRole('button', { name: /sample/i }).first();
      await sampleBtn.click();
      await page.waitForTimeout(250);

      await page.goto(`${baseUrl}/auth?mode=signin`, { waitUntil: 'networkidle' });
      await page.locator('input[type="email"], input[name*="email" i]').first().fill('s5@example.com');
      await page.locator('input[type="password"]').first().fill('password123');
      await page.locator('form button[type="submit"], form button').filter({ hasText: /sign in|log in/i }).first().click();

      await page.waitForURL('**/dashboard*', { timeout: 6000 });
      await page.waitForTimeout(350);

      assert.ok(
        mock.getCalls('POST', '/rest/v1/tests').length >= 1 || mock.state.tests.length >= 1,
        'Expected sample passage created in Guest mode to push to /rest/v1/tests on sign-in'
      );

      await gotoOk(page, `${baseUrl}/dashboard/reading/`);
      await checkPageQuality(page, '/dashboard/reading/ post-signin');
      col.assertClean('Scenario 5 Guest->Cloud->Reading');
    } finally {
      await ctx.close();
    }
  });

  // Scenario 6: Mobile learner (390x844) full journey across /, /auth, /dashboard, /dashboard/reading/ + sidebar toggle
  await check('F1', 'Scenario 6: Mobile (390x844) full journey across /, /auth, /dashboard, /dashboard/reading/ with sidebar toggle', async () => {
    const ctx = await createIsolatedContext(browser, { viewport: { width: 390, height: 844 } });
    await installSupabaseMock(ctx, {});
    const page = await ctx.newPage();
    const col = attachCollectors(page, baseUrl);
    try {
      for (const route of ['/', '/auth', '/dashboard', '/dashboard/reading/']) {
        await page.goto(`${baseUrl}${route}`, { waitUntil: 'networkidle' });
        await checkPageQuality(page, `Mobile ${route}`);
      }

      // Toggle sidebar on mobile at /dashboard/reading/
      const toggleBtn = page.getByRole('button', { name: /menu|sidebar|nav|toggle/i }).first();
      assert.ok((await toggleBtn.count()) > 0, 'Mobile Reading workspace missing sidebar toggle button');
      await toggleBtn.click();
      await page.waitForTimeout(150);
      await assertNoHorizontalOverflow(page, 'Mobile /dashboard/reading/ after sidebar toggle');
      col.assertClean('Scenario 6 Mobile Journey');
    } finally {
      await ctx.close();
    }
  });

  return { tier: 4, name: 'Tier 4 — Real-World UI, Responsive & Reading Regression', results };
}
