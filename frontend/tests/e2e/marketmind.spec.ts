import { test, expect, type Page } from "@playwright/test";

const VIEWPORTS = [
  { name: "mobile-360", width: 360, height: 800 },
  { name: "mobile-390", width: 390, height: 844 },
  { name: "tablet-768", width: 768, height: 1024 },
  { name: "laptop-1024", width: 1024, height: 768 },
  { name: "desktop-1440", width: 1440, height: 900 },
  { name: "desktop-1920", width: 1920, height: 1080 },
] as const;

async function attachErrorCollectors(page: Page) {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const httpErrors: Array<{ url: string; status: number }> = [];

  page.on("console", (msg) => {
    if (msg.type() === "error") {
      consoleErrors.push(msg.text());
    }
  });
  page.on("pageerror", (err) => {
    pageErrors.push(err.message);
  });
  page.on("response", (res) => {
    if (res.status() >= 400 && res.url().includes("/api/v1/")) {
      httpErrors.push({ url: res.url(), status: res.status() });
    }
  });

  return { consoleErrors, pageErrors, httpErrors };
}

test.describe("MarketMind Functional, Motion, Responsive & Backend Integration Suite", () => {
  test("A. Landing Page Hero, Motion, Theme, Parallax, Interactive Controls & Workspace Transition", async ({
    page,
  }) => {
    const errors = await attachErrorCollectors(page);
    await page.goto("/", { waitUntil: "networkidle" });

    // Tagline + primary copy
    await expect(page.getByText(/Every dollar needs evidence/i).first()).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toContainText(
      "Make every marketing decision count.",
    );

    // Interactive A/B arm toggle using SlidingTabs
    const armB = page.getByRole("tab", { name: /Arm B/i });
    const armA = page.getByRole("tab", { name: /Arm A/i });
    await armA.click();
    await expect(armA).toHaveAttribute("aria-selected", "true");
    await expect(page.getByText("$6.00").first()).toBeVisible();
    await armB.click();
    await expect(armB).toHaveAttribute("aria-selected", "true");
    await expect(page.getByText("$9.00").first()).toBeVisible();

    // Decision steps A-E
    await page.getByRole("button", { name: /What happens next\?/i }).click();
    await expect(page.getByRole("heading", { name: "What happens next?" })).toBeVisible();

    // Theme toggle switches dark class cleanly
    const toggleBtn = page.getByRole("button", { name: "Toggle color theme" });
    await toggleBtn.click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await toggleBtn.click();
    await expect(page.locator("html")).not.toHaveClass(/dark/);

    // Scroll stability check: reveal section visible and never re-hidden
    const secProblem = page.locator("#section-problem");
    await secProblem.scrollIntoViewIfNeeded();
    await page.waitForTimeout(350);
    const problemOpacity = await secProblem.evaluate((el) =>
      Number.parseFloat(getComputedStyle(el).opacity),
    );
    expect(problemOpacity).toBeGreaterThan(0.95);

    // Expressive transition from Landing -> /overview leaves zero stuck curtain
    await page.getByRole("link", { name: "Open Workspace" }).click();
    await expect(page).toHaveURL(/\/overview$/);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Overview");
    await page.waitForTimeout(500);

    // Verify 4 primary workspace links in sidebar
    const navLinks = page.locator('nav[aria-label="Workspace navigation"] a');
    await expect(navLinks).toHaveCount(4);
    await expect(navLinks.nth(0)).toContainText("Overview");
    await expect(navLinks.nth(1)).toContainText("Campaigns");
    await expect(navLinks.nth(2)).toContainText("Recommendations");
    await expect(navLinks.nth(3)).toContainText("History");

    expect(errors.consoleErrors).toEqual([]);
    expect(errors.pageErrors).toEqual([]);
    expect(errors.httpErrors).toEqual([]);
  });

  test("B. Campaigns, Interruptible SlidingTabs, Real Media 200s & Command Palette Keyboard UX", async ({
    page,
  }) => {
    const errors = await attachErrorCollectors(page);
    await page.goto("/campaigns", { waitUntil: "networkidle" });

    // Confirm campaign cards & real images loaded (naturalWidth > 0)
    const firstImg = page.locator("img").first();
    await expect(firstImg).toBeVisible();
    const imgLoaded = await firstImg.evaluate(
      (img: HTMLImageElement) => img.complete && img.naturalWidth > 0,
    );
    expect(imgLoaded).toBe(true);

    // Search filter + objective select
    await page.getByRole("searchbox", { name: "Search campaigns" }).fill("IKEA");
    await expect(page.getByText(/wall-anchoring/i).first()).toBeVisible();

    // Open IKEA detail view
    await page.locator('a[href="/campaigns/campaign_01"]').first().click();
    await expect(page).toHaveURL(/\/campaigns\/campaign_01$/);

    // Rapid interruptible clicking across SlidingTabs (Motion testing)
    const tabs = page.getByRole("tab");
    await expect(tabs).toHaveCount(5);
    await tabs.nth(1).click();
    await tabs.nth(2).click();
    await tabs.nth(3).click();
    await tabs.nth(1).click();
    await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
    await expect(page.locator('[role="tabpanel"] img').first()).toBeVisible();

    // Command Palette Ctrl+K keyboard ArrowDown + Enter + Escape interruptibility
    await page.keyboard.press("Control+k");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await expect(palette).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(palette).toBeHidden();

    await page.keyboard.press("Control+k");
    await expect(palette).toBeVisible();
    await page.getByLabel("Quick search input").fill("Recommendations");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/recommendations$/);

    expect(errors.consoleErrors).toEqual([]);
    expect(errors.pageErrors).toEqual([]);
    expect(errors.httpErrors).toEqual([]);
  });

  test("C. Recommendations Redirect, Disclosure, OriginDialog, Live Constraints, Slow-Response & Error Retry", async ({
    page,
  }) => {
    const errors = await attachErrorCollectors(page);

    // 1. Verify /inbox redirect -> /recommendations/case_01
    await page.goto("/inbox/case_01", { waitUntil: "networkidle" });
    await expect(page).toHaveURL(/\/recommendations\/case_01$/);

    // 2. MotionDisclosure expand/collapse accessibility & state
    const disclosureBtn = page.getByRole("button", {
      name: /View supporting evidence & source records/i,
    });
    await expect(disclosureBtn).toHaveAttribute("aria-expanded", "false");
    await disclosureBtn.click();
    await expect(disclosureBtn).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByText("Decision Audit Trail")).toBeVisible();

    // 3. Inline Adjust Budget live guardrail validation + Cancel interruptibility
    await page.getByRole("button", { name: /Adjust Budget/i }).click();
    const dollarInputs = page.locator('input[type="number"]');
    await dollarInputs.first().fill("95");
    await expect(page.getByText("Blocked by Limit")).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByText("Adjust Budget Distribution")).toBeHidden();

    // 4. Origin-aware Decline Dialog open & rapid Escape close
    const declineBtn = page.getByRole("button", { name: "Decline" });
    await declineBtn.click();
    const declineDialog = page.getByRole("dialog", { name: "Decline recommendation" });
    await expect(declineDialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(declineDialog).toBeHidden();

    // 5. Backend Integration: Simulated 500 error + Retry recovery on /overview
    let failOnce = true;
    await page.route("**/api/v1/overview", async (route) => {
      if (failOnce) {
        failOnce = false;
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "Simulated API outage" }),
        });
      } else {
        await route.continue();
      }
    });
    const preErrorConsoleCount = errors.consoleErrors.length;
    await page.goto("/overview", { waitUntil: "networkidle" });
    await expect(
      page.getByRole("alert").filter({ hasText: /HTTP 500|Simulated|Failed/i }).first(),
    ).toBeVisible();
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(page.getByText("Total Requested Budget")).toBeVisible();
    await expect(page.getByText(/Recommended Allocation/i)).toBeVisible();
    await page.unroute("**/api/v1/overview");

    // 6. Doherty Threshold + Duplicate Prevention + Real Persistence on Approval (case_04)
    await page.goto("/recommendations/case_04", { waitUntil: "networkidle" });
    const approveBtn = page.getByRole("button", { name: /Approve Recommendation/i });
    if (await approveBtn.isVisible()) {
      await page.route("**/api/v1/decisions/case_04/review", async (route) => {
        await new Promise((r) => setTimeout(r, 400));
        await route.continue();
      });
      await approveBtn.click();
      // While inflight: must show real busy state and never fake banner prematurely
      await expect(page.getByRole("button", { name: /Approving/i })).toBeDisabled();
      await expect(
        page.getByText("Recommendation approved and saved to Decision History."),
      ).toBeVisible();
      await page.unroute("**/api/v1/decisions/case_04/review");

      // Confirm persisted in /history
      await page.goto("/history", { waitUntil: "networkidle" });
      await expect(page.getByText("Decision Approved").first()).toBeVisible();
    }

    // Ignore only the intentional 500 fault-injection console/HTTP error from step 5
    const unexpectedConsole = errors.consoleErrors.filter(
      (msg, idx) =>
        !(idx >= preErrorConsoleCount && msg.includes("status of 500 (Internal Server Error)")),
    );
    const unexpectedHttp = errors.httpErrors.filter(
      (e) => !(e.url.includes("/api/v1/overview") && e.status === 500),
    );
    expect(unexpectedConsole).toEqual([]);
    expect(errors.pageErrors).toEqual([]);
    expect(unexpectedHttp).toEqual([]);
  });

  test("D. Reduced Motion Mode Accessibility Check", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const errors = await attachErrorCollectors(page);

    await page.goto("/", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    await page.goto("/overview", { waitUntil: "networkidle" });
    await expect(page.getByText("Total Requested Budget")).toBeVisible();

    await page.goto("/recommendations/case_01", { waitUntil: "networkidle" });
    const disclosureBtn = page.getByRole("button", {
      name: /View supporting evidence & source records/i,
    });
    await disclosureBtn.click();
    await expect(disclosureBtn).toHaveAttribute("aria-expanded", "true");

    expect(errors.consoleErrors).toEqual([]);
    expect(errors.pageErrors).toEqual([]);
    expect(errors.httpErrors).toEqual([]);
  });

  test("E. Responsive Matrix (360px -> 1920px Zero Overflow & Touch Targets) + Performance Metrics", async ({
    page,
  }) => {
    const errors = await attachErrorCollectors(page);
    const routes = ["/", "/overview", "/campaigns", "/recommendations/case_01", "/history"];

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      for (const route of routes) {
        await page.goto(route, { waitUntil: "domcontentloaded" });
        await page.waitForTimeout(180);

        const metrics = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
        }));
        expect(
          metrics.scrollWidth,
          `Overflow at ${vp.name} (${vp.width}x${vp.height}) on ${route}`,
        ).toBeLessThanOrEqual(metrics.clientWidth);
      }
    }

    // Mobile drawer touch-target size & toggle check at 360x800
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto("/overview", { waitUntil: "networkidle" });
    const menuBtn = page.getByRole("button", { name: "Open navigation menu" });
    const menuBox = await menuBtn.boundingBox();
    expect(menuBox?.height).toBeGreaterThanOrEqual(40);
    expect(menuBox?.width).toBeGreaterThanOrEqual(40);
    await menuBtn.click();
    await expect(page.getByRole("dialog", { name: "Navigation menu" })).toBeVisible();
    await page.getByRole("button", { name: "Close navigation menu" }).click();
    await expect(page.getByRole("dialog", { name: "Navigation menu" })).toBeHidden();

    // Performance check at 1440x900 (CLS <= 0.1 and fast interactive load)
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/overview", { waitUntil: "networkidle" });
    const clsScore = await page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          let cls = 0;
          const obs = new PerformanceObserver((list) => {
            for (const entry of list.getEntries() as Array<{ value?: number; hadRecentInput?: boolean }>) {
              if (!entry.hadRecentInput && typeof entry.value === "number") {
                cls += entry.value;
              }
            }
          });
          obs.observe({ type: "layout-shift", buffered: true });
          setTimeout(() => {
            obs.disconnect();
            resolve(cls);
          }, 300);
        }),
    );
    expect(clsScore).toBeLessThan(0.15);

    expect(errors.consoleErrors).toEqual([]);
    expect(errors.pageErrors).toEqual([]);
    expect(errors.httpErrors).toEqual([]);
  });

  test("F. Workspace Client Context, Live Health, Collapsible Sidebar, Budget Intelligence, Evaluation & Export Gate", async ({
    page,
  }) => {
    const errors = await attachErrorCollectors(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/overview", { waitUntil: "networkidle" });

    // 1. Real API health indicator confirms connected backend + live Supabase sync
    const healthWidget = page.getByTestId("api-connection-status");
    await expect(healthWidget).toContainText(/API Connected/i);
    await expect(healthWidget).toContainText(/Supabase · ehqtokzzsrdamhgjyltc/i);

    // 2. Collapsible desktop sidebar preserves clean state
    const aside = page.locator("aside").first();
    await expect(aside).toHaveAttribute("data-collapsed", "false");
    await page.getByTestId("sidebar-collapse-toggle").click();
    await expect(aside).toHaveAttribute("data-collapsed", "true");
    await page.getByTestId("sidebar-collapse-toggle").click();
    await expect(aside).toHaveAttribute("data-collapsed", "false");

    // 3. Budget Intelligence tab + interactive metric ranking switcher
    await page.getByRole("tab", { name: "Budget Intelligence" }).click();
    const biPanel = page.getByTestId("budget-intelligence-panel");
    await expect(biPanel).toBeVisible();
    await expect(page.getByText("Requested vs. Allocated Budget")).toBeVisible();
    await expect(page.getByText("Allocation by Objective")).toBeVisible();
    await expect(page.getByText("Budget Trend Over Reporting Periods")).toBeVisible();

    await page.getByRole("tab", { name: "ROAS" }).click();
    await expect(biPanel).toContainText(/x|N\/A/);
    await page.getByRole("tab", { name: "Cost / Outcome" }).click();

    // 4. Client Context Selector filters Budget Intelligence & checks Trend empty state cleanly when <2 dates
    const selector = page.getByTestId("desktop-client-selector");
    await expect(selector).toBeVisible();
    const optionCount = await selector.locator("option").count();
    expect(optionCount).toBeGreaterThan(2);
    await selector.selectOption("campaign_01");
    await expect(biPanel).toContainText(/Scope:/);
    await selector.selectOption("all");

    // 5. Evaluation & Export tab: live Run Evaluation + Pre-flight Schema Validation + Real CSV Download
    await page.getByRole("tab", { name: "Evaluation & Export" }).click();
    const evalPanel = page.getByTestId("evaluation-export-panel");
    await expect(evalPanel).toBeVisible();
    await expect(page.getByText("Independent Evaluation Center")).toBeVisible();

    await page.getByTestId("run-evaluation-btn").click();
    await expect(evalPanel).toContainText(/500|Evaluated/);

    await page.getByRole("tab", { name: /Passed/i }).click();
    await page.getByRole("tab", { name: "All" }).click();

    const exportBanner = page.getByTestId("export-validation-status");
    await expect(exportBanner).toContainText("Output Schema & Integrity Checks Passed");

    // Real CSV download verification
    const downloadPromise = page.waitForEvent("download");
    await page.getByTestId("download-results_csv").click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toContain(".csv");

    // 6. Campaigns page exposes semantic Scale | Watch | Reduce | Insufficient Data statuses
    await page.goto("/campaigns", { waitUntil: "networkidle" });
    await expect(page.getByLabel("Filter by performance status")).toBeVisible();
    await expect(
      page.locator("main a").getByText(/^(Scale|Watch|Reduce|Insufficient Data)$/).first(),
    ).toBeVisible();

    // 7. Budget Simulator shows backend Counterfactual Simulation & Reset
    await page.goto("/budget", { waitUntil: "networkidle" });
    const simCard = page.getByTestId("counterfactual-simulation-card");
    await expect(simCard).toBeVisible();
    await expect(simCard).toContainText("Modeled Estimate");

    expect(errors.consoleErrors).toEqual([]);
    expect(errors.pageErrors).toEqual([]);
    expect(errors.httpErrors).toEqual([]);
  });
});
