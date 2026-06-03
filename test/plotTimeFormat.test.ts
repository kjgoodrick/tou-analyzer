import { describe, expect, it } from "vitest";
import { createUtilityTimeTickFormat } from "../src/plotTimeFormat";

const DENVER = "America/Denver";

function formatAll(ticks: Date[], timeZone = DENVER): string[] {
  const format = createUtilityTimeTickFormat(timeZone);
  return ticks.map((tick, index) => format(tick, index, ticks));
}

describe("utility time tick formatter", () => {
  it("uses Plot-style contextual hourly labels in utility time", () => {
    const ticks = [
      new Date("2026-05-27T06:00:00Z"),
      new Date("2026-05-27T12:00:00Z"),
      new Date("2026-05-27T18:00:00Z"),
      new Date("2026-05-28T00:00:00Z")
    ];

    expect(formatAll(ticks)).toEqual([
      "12 AM\nMay 27",
      "6 AM",
      "12 PM",
      "6 PM"
    ]);
  });

  it("uses Plot-style contextual daily labels in utility time", () => {
    const ticks = [
      new Date("2026-05-27T06:00:00Z"),
      new Date("2026-05-28T06:00:00Z"),
      new Date("2026-05-29T06:00:00Z"),
      new Date("2026-06-01T06:00:00Z")
    ];

    expect(formatAll(ticks)).toEqual([
      "27\nMay",
      "28",
      "29",
      "1\nJun"
    ]);
  });

  it("uses Plot-style contextual monthly and yearly labels in utility time", () => {
    const monthTicks = [
      new Date("2026-01-01T07:00:00Z"),
      new Date("2026-02-01T07:00:00Z"),
      new Date("2026-03-01T07:00:00Z"),
      new Date("2027-01-01T07:00:00Z")
    ];
    const yearTicks = [
      new Date("2026-01-01T07:00:00Z"),
      new Date("2027-01-01T07:00:00Z")
    ];

    expect(formatAll(monthTicks)).toEqual(["Jan\n2026", "Feb", "Mar", "Jan\n2027"]);
    expect(formatAll(yearTicks)).toEqual(["2026", "2027"]);
  });

  it("uses the provided utility timezone rather than the browser timezone", () => {
    const ticks = [
      new Date("2026-05-27T06:00:00Z"),
      new Date("2026-05-27T12:00:00Z")
    ];

    expect(formatAll(ticks, "America/Los_Angeles")).toEqual([
      "11 PM\nMay 26",
      "5 AM\nMay 27"
    ]);
  });

  it("keeps fall-back repeated hours as distinct instant ticks", () => {
    const ticks = [
      new Date("2026-11-01T07:00:00Z"),
      new Date("2026-11-01T08:00:00Z"),
      new Date("2026-11-01T09:00:00Z")
    ];

    expect(ticks.map(tick => tick.getTime())).toEqual([
      Date.parse("2026-11-01T07:00:00Z"),
      Date.parse("2026-11-01T08:00:00Z"),
      Date.parse("2026-11-01T09:00:00Z")
    ]);
    expect(formatAll(ticks)).toEqual([
      "1 AM\nNov 1",
      "1 AM",
      "2 AM"
    ]);
  });
});
