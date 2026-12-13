import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  APP_READY_TIMEOUT_MS,
  clearSavedData,
  expectMetric,
  gotoApp,
  loadSampleData,
  waitForCharts,
  watchForPageErrors
} from "./helpers";

test("imports a small CSV fixture and shows expected summary values", async ({ page }) => {
  const watcher = watchForPageErrors(page);

  await gotoApp(page);
  await page.locator("#file-input").setInputFiles(path.join(import.meta.dirname, "fixtures/small-usage.csv"));

  await expect(page.locator("#import-status")).toContainText("6 intervals loaded from small-usage.csv", {
    timeout: APP_READY_TIMEOUT_MS
  });
  await expect(page.locator("#dashboard")).toBeVisible();
  await expectMetric(page, "On-peak", "8.3%", "3 kWh");
  await expectMetric(page, "Off-peak", "91.7%", "33 kWh");
  await expect(page.locator("#date-range")).toContainText("Jul 2, 2026");
  await expect(page.locator("#date-range")).toContainText("Aug 1, 2026");
  await waitForCharts(page);
  watcher.assertNoErrors();
});

test("cycles the theme button through dark and system themes", async ({ page }) => {
  const watcher = watchForPageErrors(page);

  await page.emulateMedia({ colorScheme: "light" });
  await gotoApp(page);

  const root = page.locator("html");
  const toggle = page.locator("#theme-toggle");
  await expect(root).toHaveAttribute("data-theme", "light");
  await expect(root).toHaveAttribute("data-theme-choice", "system");
  await expect(toggle).toHaveAttribute("aria-label", "System theme. Switch to dark theme");

  await toggle.click();
  await expect(root).toHaveAttribute("data-theme", "dark");
  await expect(root).toHaveAttribute("data-theme-choice", "dark");
  await expect(toggle).toHaveAttribute("aria-label", "Dark theme. Return to system theme");

  await toggle.click();
  await expect(root).toHaveAttribute("data-theme", "light");
  await expect(root).toHaveAttribute("data-theme-choice", "system");
  await expect(toggle).toHaveAttribute("aria-label", "System theme. Switch to dark theme");
  watcher.assertNoErrors();
});

test("restores saved sample data after reload and clears back to empty state", async ({ page }) => {
  const watcher = watchForPageErrors(page);

  await gotoApp(page);
  await clearSavedData(page);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator("#dashboard")).toBeHidden();

  await loadSampleData(page);
  await page.reload({ waitUntil: "domcontentloaded" });

  await expect(page.locator("#import-status")).toContainText(/intervals loaded from Utah residential sample profile \(2021-2023\)/i, {
    timeout: APP_READY_TIMEOUT_MS
  });
  await expect(page.locator("#dashboard")).toBeVisible();

  await page.getByRole("button", { name: "Clear current data" }).click();
  await expect(page.locator("#dashboard")).toBeHidden();
  await expect(page.getByText("No data loaded. Import a local file or load the sample dataset.")).toBeVisible();
  watcher.assertNoErrors();
});

test("shows a user-facing error for a malformed CSV upload", async ({ page }) => {
  const watcher = watchForPageErrors(page);

  await gotoApp(page);
  await page.locator("#file-input").setInputFiles(path.join(import.meta.dirname, "fixtures/malformed-usage.csv"));

  await expect(page.locator("#import-status")).toHaveText("No valid usage rows were found.", {
    timeout: APP_READY_TIMEOUT_MS
  });
  await expect(page.locator("#import-status")).toHaveClass(/error/);
  await expect(page.locator("#dashboard")).toBeHidden();
  watcher.assertNoErrors();
});

test("switches meters within a saved multi-site CSV", async ({ page }) => {
  await gotoApp(page);
  const csv = [
    "site_name,item_number,meter_number,timestamp_local,usage_kwh",
    "North,01,001,2026-07-01T18:00:00-06:00,3",
    "South,02,002,2026-07-01T18:00:00-06:00,9",
    "Unknown,,,2026-07-01T18:00:00-06:00,1"
  ].join("\n");
  await page.locator("#file-input").setInputFiles({
    name: "sites.csv", mimeType: "text/csv", buffer: Buffer.from(csv)
  });
  const sites = page.getByRole("combobox", { name: "Site", exact: true });
  await expect(sites.locator("option:checked")).toHaveText("Item #01 · Meter #001", { timeout: APP_READY_TIMEOUT_MS });
  await expectMetric(page, "On-peak", "100%", "3 kWh");
  await sites.selectOption({ label: "Item #02 · Meter #002" });
  await expect(page.locator("#site-address")).toHaveText("South");
  await expectMetric(page, "On-peak", "100%", "9 kWh");
  await page.reload();
  await expect(sites.locator("option:checked")).toHaveText("Item #02 · Meter #002");
  await sites.selectOption({ label: "Unknown" });
  await expectMetric(page, "On-peak", "100%", "1 kWh");
  await expect(page.locator("#site-address")).toBeHidden();
  await expect(page.locator("#import-status")).not.toContainText("Catalog Error");
  await waitForCharts(page);
});
