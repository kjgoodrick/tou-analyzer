import { expect, test } from "@playwright/test";
import { gotoApp, loadSampleData, plotElementTags, tagPlotElements, waitForCharts, watchForPageErrors } from "./helpers";

test("keeps import controls, charts, and tables usable on a mobile viewport", async ({ page }) => {
  const watcher = watchForPageErrors(page);

  await gotoApp(page);
  await expect(page.getByRole("button", { name: "Load sample data" })).toBeVisible();
  await expect(page.locator("#file-input")).toBeVisible();

  await loadSampleData(page);
  await waitForCharts(page);

  await expect(page.locator("#headline-metrics .metric")).toHaveCount(5);
  await expect(page.locator("#usage-chart svg")).toHaveCount(3);
  await expect(page.locator("#monthly-bills-chart svg")).toBeVisible();
  await expect(page.locator("#monthly-table")).toBeVisible();
  await expect(page.locator("#line-table")).toBeVisible();

  await page.locator("#monthly-table").evaluate(element => {
    element.scrollLeft = element.scrollWidth;
  });
  await expect(page.locator("#monthly-table table")).toBeVisible();
  watcher.assertNoErrors();
});

test("does not redraw charts for mobile height-only viewport changes", async ({ page }) => {
  const watcher = watchForPageErrors(page);

  await gotoApp(page);
  await loadSampleData(page);
  await waitForCharts(page);

  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();
  if (!viewport) return;
  const usagePlotTags = await tagPlotElements(page, "#usage-chart .plot", "usage");
  const monthlyProfilePlotTags = await tagPlotElements(page, "#monthly-profile-chart .plot", "monthly-profile");

  await page.setViewportSize({ width: viewport.width, height: Math.max(560, viewport.height - 140) });
  await page.waitForTimeout(450);

  await expect(page.locator("#usage-chart svg")).toHaveCount(3);
  await expect(page.locator("#monthly-profile-chart svg")).toBeVisible();
  await expect.poll(() => plotElementTags(page, "#usage-chart .plot")).toEqual(usagePlotTags);
  await expect.poll(() => plotElementTags(page, "#monthly-profile-chart .plot")).toEqual(monthlyProfilePlotTags);
  watcher.assertNoErrors();
});
