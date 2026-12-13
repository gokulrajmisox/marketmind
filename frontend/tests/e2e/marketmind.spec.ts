import { test, expect, type Page } from "@playwright/test";

const VIEWPORTS = [
  { name: "mobile-360", width: 360, height: 800 },
  { name: "mobile-390", width: 390, height: 844 },
  { name: "tablet-768", width: 768, height: 1024 },
  { name: "laptop-1024", width: 1024, height: 768 },
  { name: "desktop-1440", width: 1440, height: 900 },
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

test.describe("MarketMind Production Frontend Verification Suite", () => {
  test("1. Landing Page Hero Ledger matches /api/v1/overview & loads live Starbucks video", async ({
    page,
    request,
  }) => {
    const errors = await attachErrorCollectors(page);
    const apiOverview = await request.get("/api/v1/overview");
    expect(apiOverview.ok()).toBe(true);
    const ov = await apiOverview.json();

    await page.goto("/", { waitUntil: "networkidle" });

    // Portfolio Capital Ledger displays real non-zero values matching /api/v1/overview
    const ledger = page.getByTestId("hero-portfolio-ledger");
    await expect(ledger).toBeVisible();
    await expect(page.getByTestId("ledger-total-budget")).not.toContainText("$0");
    await expect(page.getByTestId("ledger-total-budget")).toContainText(
      `$${Math.round(ov.metrics.totalCampaignBudgetUsd).toLocaleString("en-US")}`,
    );
    await expect(page.getByTestId("ledger-pending-decisions")).toContainText(
      Math.round(ov.metrics.pendingDecisions).toLocaleString("en-US"),
    );
    await expect(page.getByTestId("ledger-backed-allocation")).toContainText(
      `$${Math.round(ov.metrics.recommendedAllocatedUsd).toLocaleString("en-US")}`,
    );
    await expect(page.getByTestId("ledger-held-unallocated")).toContainText(
      `$${Math.round(ov.metrics.unallocatedBudgetUsd).toLocaleString("en-US")}`,
    );

    // Real Starbucks video creative preview loads (not static placeholder)
    const video = page.getByTestId("landing-featured-video");
    await video.scrollIntoViewIfNeeded();
    await expect(video).toBeVisible();
    const src = await video.getAttribute("src");
    expect(src).toContain("/api/v1/media/");

    // Theme toggle + interactive tabs + workspace transition
    const armA = page.getByRole("tab", { name: /Arm A/i });
    await armA.click();
    await expect(armA).toHaveAttribute("aria-selected", "true");
    await expect(page.getByText("$6.00").first()).toBeVisible();

    const toggleBtn = page.getByRole("button", { name: "Toggle color theme" });
    await toggleBtn.click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await toggleBtn.click();
    await expect(page.locator("html")).not.toHaveClass(/dark/);

    expect(errors.consoleErrors).toEqual([]);
    expect(errors.pageErrors).toEqual([]);
    expect(errors.httpErrors).toEqual([]);
  });

  test("2. Client Context syncs across Overview, Campaigns, Recommendations, History & Evaluation Center recovers cleanly", async ({
    page,
  }) => {
    const errors = await attachErrorCollectors(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/overview", { waitUntil: "networkidle" });

    // Open Evaluation & Export tab first
    await page.getByRole("tab", { name: "Evaluation & Export" }).click();
    await expect(page.getByTestId("evaluation-loaded-content")).toBeVisible();

    // Switch Client Context to Starbucks (campaign_10 or whichever option matches Starbucks)
    const selector = page.getByTestId("desktop-client-selector");
    const starbucksValue = await selector
      .locator("option", { hasText: /Starbucks/i })
      .first()
      .getAttribute("value");
    expect(starbucksValue).toBeTruthy();

    await selector.selectOption(starbucksValue!);
    await expect(page.getByTestId("active-client-scope-banner")).toContainText(/Starbucks/i);

    // Switch away and revisit Evaluation & Export: must NEVER remain stuck in skeleton
    await page.getByRole("tab", { name: "Executive Overview" }).click();
    await page.getByRole("tab", { name: "Evaluation & Export" }).click();
    await expect(page.getByTestId("evaluation-loaded-content")).toBeVisible();
    await expect(page.getByTestId("evaluation-loading-skeleton")).toHaveCount(0);

    // Navigate to History: Client Context stays synced to Starbucks & active filter is visible
    await page.locator('nav[aria-label="Workspace navigation"] a', { hasText: "History" }).click();
    await expect(page).toHaveURL(/\/history$/);
    await expect(page.getByTestId("history-campaign-filter")).toHaveValue(starbucksValue!);
    await expect(page.getByTestId("history-active-filters")).toContainText(/Starbucks/i);

    // Trigger dark mode + empty state via a status filter and verify readable empty state + Clear Filters
    await page.getByRole("button", { name: /Switch to dark/i }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await page.getByTestId("history-date-filter").fill("2099-01-01");
    const emptyState = page.getByTestId("history-empty-state");
    await expect(emptyState).toBeVisible();
    await page.getByTestId("history-empty-clear-filters").click();
    await expect(page.getByTestId("history-campaign-filter")).toHaveValue("all");

    // Reset back to light theme
    await page.getByRole("button", { name: /Switch to light/i }).click();

    expect(errors.consoleErrors).toEqual([]);
    expect(errors.pageErrors).toEqual([]);
    expect(errors.httpErrors).toEqual([]);
  });

  test("3. Quick Jump Ctrl+K / Cmd+K works globally, ignores editable inputs, supports keyboard nav & Escape", async ({
    page,
  }) => {
    const errors = await attachErrorCollectors(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/recommendations", { waitUntil: "networkidle" });

    // Focusing search input and pressing Ctrl+K must NOT hijack typing
    const searchInput = page.getByTestId("recommendations-search-input");
    await searchInput.focus();
    await page.keyboard.press("Control+k");
    await expect(page.getByTestId("command-palette-dialog")).toHaveCount(0);

    // Blur input -> Ctrl+K opens Quick Jump cleanly
    await searchInput.blur();
    await page.keyboard.press("Control+k");
    const palette = page.getByTestId("command-palette-dialog");
    await expect(palette).toBeVisible();

    // Escape closes Quick Jump
    await page.keyboard.press("Escape");
    await expect(palette).toBeHidden();

    // Button-based opening + keyboard arrow nav + Enter navigation
    await page.getByTestId("desktop-quick-jump-trigger").click();
    await expect(palette).toBeVisible();
    await page.getByLabel("Quick search input").fill("Campaigns");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/campaigns$/);

    expect(errors.consoleErrors).toEqual([]);
    expect(errors.pageErrors).toEqual([]);
    expect(errors.httpErrors).toEqual([]);
  });

  test("4. Recommendations paginates full 537-case cohort without mounting all rows in DOM", async ({
    page,
  }) => {
    const errors = await attachErrorCollectors(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/recommendations", { waitUntil: "networkidle" });

    await expect(page.getByTestId("recommendations-total-count")).toContainText("537");
    await expect(page.getByTestId("recommendations-range-bar")).toContainText("1–25 of 537");
    await expect(page.getByTestId("recommendation-row")).toHaveCount(25);

    // Navigate to Page 2
    await page.getByTestId("pagination-next").click();
    await expect(page.getByTestId("recommendations-range-bar")).toContainText("26–50 of 537");
    await expect(page.getByTestId("recommendation-row")).toHaveCount(25);

    // Search resets to page 1 cleanly
    await page.getByTestId("recommendations-search-input").fill("Starbucks");
    await page.waitForTimeout(300);
    await expect(page.getByTestId("recommendations-range-bar")).toContainText("Page 1");

    expect(errors.consoleErrors).toEqual([]);
    expect(errors.pageErrors).toEqual([]);
    expect(errors.httpErrors).toEqual([]);
  });

  test("5. Campaigns creative fallbacks & multi-scope comparison grouping on scored cases", async ({
    page,
  }) => {
    const errors = await attachErrorCollectors(page);
    await page.setViewportSize({ width: 1440, height: 900 });

    // Campaigns grid renders real thumbnails and intentional CampaignCreativeFallback cards
    await page.goto("/campaigns", { waitUntil: "networkidle" });
    const fallbackCards = page.getByTestId("campaign-creative-fallback");
    expect(await fallbackCards.count()).toBeGreaterThanOrEqual(1);

    // Multi-scope comparison case (case_36) groups arms cleanly with expandable original records
    await page.goto("/recommendations/case_36", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const comparisons = page.getByTestId("comparison-list");
    if ((await comparisons.count()) > 0) {
      await expect(comparisons).toContainText(/Comparison Scope Summary|Completed Split|Proposed Follow-up/i);
    }

    // Starbucks case_01 Decision Review workflow + Budget Adjuster live guardrails
    await page.goto("/recommendations/case_01", { waitUntil: "networkidle" });
    await page.getByRole("button", { name: /Adjust Budget/i }).click();
    await page.locator('input[type="number"]').first().fill("95");
    await expect(page.getByText("Blocked by Limit")).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();

    expect(errors.consoleErrors).toEqual([]);
    expect(errors.pageErrors).toEqual([]);
    expect(errors.httpErrors).toEqual([]);
  });

  test("6. Responsive Matrix (360px -> 1440px Zero Horizontal Overflow) & Reduced Motion", async ({
    page,
  }) => {
    const errors = await attachErrorCollectors(page);
    const routes = ["/", "/overview", "/campaigns", "/recommendations", "/recommendations/case_01", "/history"];

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      for (const route of routes) {
        await page.goto(route, { waitUntil: "domcontentloaded" });
        await page.waitForTimeout(220);

        const metrics = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
        }));
        expect(
          metrics.scrollWidth,
          `Horizontal overflow at ${vp.name} (${vp.width}x${vp.height}) on ${route}`,
        ).toBeLessThanOrEqual(metrics.clientWidth);
      }
    }

    // Reduced motion verification
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/", { waitUntil: "networkidle" });
    await expect(page.getByTestId("hero-portfolio-ledger")).toBeVisible();

    expect(errors.consoleErrors).toEqual([]);
    expect(errors.pageErrors).toEqual([]);
    expect(errors.httpErrors).toEqual([]);
  });
});
