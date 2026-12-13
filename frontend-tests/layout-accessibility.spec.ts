import { expect, test } from "@playwright/test";
import {
  expectNoUnnamedButtons,
  gotoApp,
  loadSampleData,
  plotElementTags,
  tagPlotElements,
  waitForCharts,
  watchForPageErrors
} from "./helpers";

test("redraws charts after a viewport resize", async ({ page }) => {
  const watcher = watchForPageErrors(page);

  await gotoApp(page);
  await loadSampleData(page);
  await waitForCharts(page);

  const usagePlotTags = await tagPlotElements(page, "#usage-chart .plot", "usage");
  const monthlyBillPlotTags = await tagPlotElements(page, "#monthly-bills-chart .plot", "monthly-bills");
  const initialWidth = await page.locator("#usage-chart svg").first().evaluate(svg => svg.getBoundingClientRect().width);
  await page.setViewportSize({ width: 980, height: 720 });
  await expect.poll(() => page.locator("#usage-chart svg").first().evaluate(svg => svg.getBoundingClientRect().width)).not.toBe(initialWidth);
  await expect(page.locator("#usage-chart svg")).toHaveCount(3);
  await expect(page.locator("#monthly-bills-chart svg")).toBeVisible();
  await expect.poll(() => plotElementTags(page, "#usage-chart .plot")).toEqual(usagePlotTags);
  await expect.poll(() => plotElementTags(page, "#monthly-bills-chart .plot")).toEqual(monthlyBillPlotTags);
  watcher.assertNoErrors();
});

test("keeps plot elements while resizing within the monthly profile breakpoint", async ({ page }) => {
  const watcher = watchForPageErrors(page);

  await gotoApp(page);
  await loadSampleData(page);
  await waitForCharts(page);
  await expect.poll(() => page.locator("#monthly-profile-chart").evaluate(element => element.getBoundingClientRect().width)).toBeGreaterThan(720);

  const monthlyBillPlotTags = await tagPlotElements(page, "#monthly-bills-chart .plot", "monthly-bills");
  const monthlyProfilePlotTags = await tagPlotElements(page, "#monthly-profile-chart .plot", "monthly-profile");
  await page.setViewportSize({ width: 1180, height: 720 });
  await expect.poll(() => page.locator("#monthly-profile-chart").evaluate(element => element.getBoundingClientRect().width)).toBeGreaterThan(720);
  await expect.poll(() => plotElementTags(page, "#monthly-bills-chart .plot")).toEqual(monthlyBillPlotTags);
  await expect.poll(() => plotElementTags(page, "#monthly-profile-chart .plot")).toEqual(monthlyProfilePlotTags);
  watcher.assertNoErrors();
});

test("rerenders only the monthly profile chart when crossing its column breakpoint", async ({ page }) => {
  const watcher = watchForPageErrors(page);

  await gotoApp(page);
  await loadSampleData(page);
  await waitForCharts(page);
  await expect.poll(() => page.locator("#monthly-profile-chart").evaluate(element => element.getBoundingClientRect().width)).toBeGreaterThan(720);

  const monthlyBillPlotTags = await tagPlotElements(page, "#monthly-bills-chart .plot", "monthly-bills");
  const monthlyProfilePlotTags = await tagPlotElements(page, "#monthly-profile-chart .plot", "monthly-profile");
  await page.setViewportSize({ width: 700, height: 720 });
  await expect.poll(() => page.locator("#monthly-profile-chart").evaluate(element => element.getBoundingClientRect().width)).toBeLessThan(720);
  await expect.poll(() => plotElementTags(page, "#monthly-bills-chart .plot")).toEqual(monthlyBillPlotTags);
  await expect.poll(() => plotElementTags(page, "#monthly-profile-chart .plot")).not.toEqual(monthlyProfilePlotTags);
  await expect(page.locator("#monthly-profile-chart svg")).toBeVisible();
  watcher.assertNoErrors();
});

test("has accessible names and keyboard focus for core controls", async ({ page }) => {
  const watcher = watchForPageErrors(page);

  await gotoApp(page);
  await expectNoUnnamedButtons(page);
  await expect(page.getByRole("button", { name: /theme/i })).toBeVisible();
  await expect(page.getByRole("button", { name: "Import from extension" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Load sample data" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Clear current data" })).toBeVisible();
  const policy = page.getByRole("contentinfo").getByRole("link", { name: "Utility Energy Downloader privacy policy" });
  await expect(policy).toBeVisible();
  await expect(policy).toHaveAttribute("href", "https://github.com/kjgoodrick/utility-energy-downloader/blob/main/PRIVACY.md");

  await page.keyboard.press("Tab");
  await expect(page.locator("#theme-toggle")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.locator("#file-input")).toBeFocused();

  await loadSampleData(page);
  await expectNoUnnamedButtons(page);
  await expect(policy).toBeVisible();
  await expect(page.getByLabel("Residence type")).toBeVisible();
  await expect(page.locator("#service-phase")).toBeVisible();
  await expect(page.getByLabel("Paperless billing credit")).toBeVisible();
  await expect(page.locator("#shift-percent")).toBeVisible();
  await expect(page.locator("#ev-count")).toBeVisible();
  watcher.assertNoErrors();
});
