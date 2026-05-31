import { describe, expect, it } from "vitest";
import { compareMonthlyUsage, compareRates, groupMonthly, runMonthlyScenario, runScenario } from "../src/analysis";
import { SAMPLE_ROWS } from "../src/data";

describe("scenarios", () => {
  it("compares rates from monthly aggregates without interval rows", () => {
    const fromRows = compareRates(SAMPLE_ROWS);
    const fromMonthly = compareMonthlyUsage(
      groupMonthly(SAMPLE_ROWS),
      {
        loadedStart: fromRows.overall.loadedStart,
        loadedEnd: fromRows.overall.loadedEnd,
        intervalCount: SAMPLE_ROWS.length
      }
    );

    expect(fromMonthly.overall.totalKwh).toBe(fromRows.overall.totalKwh);
    expect(fromMonthly.overall.onPeakKwh).toBe(fromRows.overall.onPeakKwh);
    expect(fromMonthly.overall.offPeakKwh).toBe(fromRows.overall.offPeakKwh);
    expect(fromMonthly.overall.standardTotal).toBe(fromRows.overall.standardTotal);
    expect(fromMonthly.overall.touTotal).toBe(fromRows.overall.touTotal);
  });

  it("models on-peak shifting and EV annual energy", () => {
    const inputs = {
      shiftOnPeakPercent: 50,
      evCount: 2,
      evAnnualMiles: 12000,
      evMilesPerKwh: 3,
      evOffPeakShare: 0.9
    };
    const scenario = runScenario(SAMPLE_ROWS, inputs);

    expect(scenario.shiftedKwh).toBeGreaterThan(0);
    expect(scenario.evAnnualKwh).toBe(8000);
    expect(scenario.evMonthlyKwh).toBeCloseTo(666.667, 3);
    expect(scenario.shiftedComparison.overall.intervalCount).toBeGreaterThan(SAMPLE_ROWS.length);
  });

  it("keeps row-based and monthly-aggregate scenarios aligned", () => {
    const rows = compareRates(SAMPLE_ROWS);
    const inputs = {
      shiftOnPeakPercent: 25,
      evCount: 1,
      evAnnualMiles: 9000,
      evMilesPerKwh: 3,
      evOffPeakShare: 0.8
    };

    const fromRows = runScenario(SAMPLE_ROWS, inputs);
    const fromMonthly = runMonthlyScenario(
      groupMonthly(SAMPLE_ROWS),
      {
        loadedStart: rows.overall.loadedStart,
        loadedEnd: rows.overall.loadedEnd,
        intervalCount: SAMPLE_ROWS.length
      },
      inputs
    );

    expect(fromMonthly.shiftedKwh).toBeCloseTo(fromRows.shiftedKwh, 6);
    expect(fromMonthly.evStandardAnnualCost).toBe(fromRows.evStandardAnnualCost);
    expect(fromMonthly.evTouAnnualCost).toBe(fromRows.evTouAnnualCost);
    expect(fromMonthly.shiftedComparison.overall.standardTotal).toBe(fromRows.shiftedComparison.overall.standardTotal);
    expect(fromMonthly.shiftedComparison.overall.touTotal).toBe(fromRows.shiftedComparison.overall.touTotal);
  });
});
