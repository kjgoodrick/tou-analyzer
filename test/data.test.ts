import { describe, expect, it } from "vitest";
import { buildUsageNormalizationSql, normalizeUsageRows } from "../src/data";

describe("data import", () => {
  it("normalizes in-memory sample rows", () => {
    const result = normalizeUsageRows(
      [
        {
          timestamp_local: "2026-05-08T01:00:00-06:00",
          usage_kwh: "1.25"
        }
      ],
      "test.csv",
      "csv"
    );
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].timestampLocal).toBe("2026-05-08T01:00:00-06:00");
    expect(result.rows[0].usageKwh).toBe(1.25);
  });

  it("keeps offset-disambiguated fall-back timestamps distinct", () => {
    const result = normalizeUsageRows(
      [
        { timestamp_local: "2026-11-01T01:00:00-07:00", usage_kwh: 2 },
        { timestamp_local: "2026-11-01T01:00:00-06:00", usage_kwh: 1 }
      ],
      "dst.csv",
      "csv"
    );
    expect(result.rows.map(row => row.timestampLocal)).toEqual([
      "2026-11-01T01:00:00-06:00",
      "2026-11-01T01:00:00-07:00"
    ]);
    expect(result.rows.map(row => row.readTimeOccurrence)).toEqual([1, 1]);
  });

  it("requires extension CSV columns and clips negative usage", () => {
    const result = normalizeUsageRows(
      [
        { timestamp: "2026-05-08T22:00:00-06:00", usage_kwh: "9" },
        { timestamp_local: "2026-05-08T23:00:00-06:00", usage_kwh: "-0.5" },
        { read_date: "2026-05-09", read_time: "00:00", usage_kwh: "2" }
      ],
      "upload.csv",
      "csv"
    );
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].timestampLocal).toBe("2026-05-08T23:00:00-06:00");
    expect(result.rows[0].usageKwh).toBe(0);
    expect(result.negativeRowsClipped).toBe(1);
    expect(result.kwhClippedToZero).toBe(0.5);
  });

  it("builds DuckDB normalization SQL for extension CSV", () => {
    const sql = buildUsageNormalizationSql(
      "raw_usage",
      "energy_usage",
      ["timestamp_local", "usage_kwh"],
      "upload"
    );
    expect(sql.createTableSql).toContain("CREATE OR REPLACE TABLE \"energy_usage\"");
    expect(sql.createTableSql).toContain("TRY_CAST(\"usage_kwh\" AS DOUBLE)");
    expect(sql.createTableSql).toContain("AS timestamp_end_local");
    expect(sql.createTableSql).toContain("TRY_CAST(\"timestamp_local\" AS TIMESTAMPTZ) AS timestamp_instant");
    expect(sql.createTableSql).toContain("timezone('America/Denver', timestamp_instant) AS timestamp_local");
    expect(sql.createTableSql).toContain("AS timestamp_end_instant");
    expect(sql.createTableSql).toContain("ORDER BY timestamp_instant, source_row");
    expect(sql.createTableSql).not.toContain("utility_time_zone");
    expect(sql.createTableSql).not.toContain("regexp_matches");
    expect(sql.createTableSql).not.toContain("CASE");
    expect(sql.createTableSql).not.toContain("REPLACE(timestamp_text");
    expect(sql.createTableSql).not.toContain("try_strptime");
    expect(sql.createTableSql).not.toContain("read_date_text");
    expect(sql.createTableSql).not.toContain("COALESCE(timestamp_instant");
    expect(sql.rowsSql).toContain("timestamp_local_text AS timestampLocal");
    expect(sql.rowsSql).toContain("ORDER BY timestamp_instant, interval_index");
    expect(sql.createTableSql.toLowerCase()).not.toContain("csv");
    expect(sql.statsSql.toLowerCase()).not.toContain("csv");
  });

  it("loads canonical Parquet with its stored timestamp text and instant", () => {
    const sql = buildUsageNormalizationSql(
      "raw_usage",
      "energy_usage",
      ["timestamp_local_text", "timestamp_local", "timestamp_instant", "usage_kwh"],
      "canonical.parquet"
    );
    expect(sql.createTableSql).toContain("NULLIF(TRIM(CAST(\"timestamp_local_text\" AS VARCHAR)), '') AS timestamp_local_text");
    expect(sql.createTableSql).toContain("TRY_CAST(\"timestamp_instant\" AS TIMESTAMPTZ) AS timestamp_instant");
    expect(sql.createTableSql).not.toContain("TRY_CAST(\"timestamp_local\" AS TIMESTAMPTZ) AS timestamp_instant");
    expect(sql.createTableSql).not.toContain("regexp_matches");
    expect(sql.createTableSql).toContain("timezone('America/Denver', timestamp_instant) AS timestamp_local");
    expect(sql.createTableSql).not.toContain("utility_time_zone");
    expect(sql.createTableSql).toContain("ORDER BY timestamp_instant, source_row");
  });

  it("can normalize using a future configured utility timezone", () => {
    const sql = buildUsageNormalizationSql(
      "raw_usage",
      "energy_usage",
      ["timestamp_local", "usage_kwh"],
      "upload",
      "America/Los_Angeles"
    );
    expect(sql.createTableSql).toContain("timezone('America/Los_Angeles', timestamp_instant) AS timestamp_local");
    expect(sql.createTableSql).toContain("TRY_CAST(\"timestamp_local\" AS TIMESTAMPTZ) AS timestamp_instant");
    expect(sql.createTableSql).not.toContain("regexp_matches");
  });

  it("rejects files that are not extension CSVs or canonical Parquet tables", () => {
    expect(() => buildUsageNormalizationSql(
      "raw_usage",
      "energy_usage",
      ["read_date", "read_time", "usage_kwh"],
      "upload.csv"
    )).toThrow("timestamp_local");
  });
});
