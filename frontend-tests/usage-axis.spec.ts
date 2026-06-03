import { expect, test } from "@playwright/test";
import { APP_READY_TIMEOUT_MS, gotoApp, waitForCharts, watchForPageErrors } from "./helpers";

test.use({
  timezoneId: "America/New_York",
  viewport: { width: 2048, height: 900 }
});

test("formats short-range usage x-axis labels without overlap in utility time", async ({ page }) => {
  const watcher = watchForPageErrors(page);

  await gotoApp(page);
  await page.locator("#file-input").setInputFiles({
    name: "six-day-hourly.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(sixDayHourlyCsv())
  });

  await expect(page.locator("#import-status")).toContainText("144 intervals loaded from six-day-hourly.csv", {
    timeout: APP_READY_TIMEOUT_MS
  });
  await waitForCharts(page);

  const axis = await page.locator("#usage-chart svg").first().evaluate(svg => {
    const labels = [...svg.querySelectorAll<SVGTextElement>('g[aria-label="x-axis tick label"] text')].map(text => {
      const box = text.getBoundingClientRect();
      const lines = [...text.querySelectorAll("tspan")].map(tspan => tspan.textContent?.trim() ?? "").filter(Boolean);
      return {
        text: lines.length ? lines.join("\n") : text.textContent?.trim() ?? "",
        x: box.x,
        width: box.width
      };
    });
    const overlaps = [];
    for (let index = 1; index < labels.length; index += 1) {
      const previous = labels[index - 1];
      const current = labels[index];
      const gap = current.x - (previous.x + previous.width);
      if (gap < 0) overlaps.push({ previous: previous.text, current: current.text, gap });
    }
    return { labels, overlaps };
  });

  expect(axis.labels.some(label => label.text.includes("12 AM") && label.text.includes("May 27"))).toBe(true);
  expect(axis.labels.flatMap(label => label.text.split("\n")).some(line => line === "2 AM")).toBe(false);
  expect(axis.overlaps).toEqual([]);
  watcher.assertNoErrors();
});

function sixDayHourlyCsv(): string {
  const rows = ["timestamp_local,usage_kwh"];
  const start = Date.UTC(2026, 4, 27);
  for (let index = 0; index < 24 * 6; index += 1) {
    const date = new Date(start + index * 60 * 60 * 1000);
    rows.push(`${isoHour(date)}-06:00,${(1 + (index % 20) / 5).toFixed(2)}`);
  }
  return rows.join("\n");
}

function isoHour(date: Date): string {
  return [
    date.getUTCFullYear(),
    "-",
    pad(date.getUTCMonth() + 1),
    "-",
    pad(date.getUTCDate()),
    "T",
    pad(date.getUTCHours()),
    ":00:00"
  ].join("");
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}
