import { ImportResult, UsageInterval } from "./types";
import { ANALYZER_UTILITY_TIME_ZONE } from "./utilityConfig";

export interface RawUsageRow {
  [key: string]: unknown;
}

export const TABLE_USAGE = "energy_usage";

export interface UsageNormalizationSql {
  createTableSql: string;
  statsSql: string;
  rowsSql: string;
}

export interface UsageColumnInfo {
  name: string;
  type?: string;
}

export function sqlIdentifier(value: string): string {
  return `"${value.replaceAll("\"", "\"\"")}"`;
}

export function sqlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function normalizeColumnInfo(columns: string[] | UsageColumnInfo[]): UsageColumnInfo[] {
  return columns.map(column => typeof column === "string" ? { name: column } : column);
}

function columnLookup(columns: UsageColumnInfo[]): Map<string, UsageColumnInfo> {
  return new Map(columns.map(column => [column.name.toLowerCase(), column]));
}

function optionalColumn(columns: UsageColumnInfo[], name: string): UsageColumnInfo | null {
  return columnLookup(columns).get(name.toLowerCase()) ?? null;
}

function requiredColumn(columns: UsageColumnInfo[], name: string): UsageColumnInfo {
  const match = optionalColumn(columns, name);
  if (!match) {
    throw new Error(`Usage data must include a ${name} column.`);
  }
  return match;
}

export function buildUsageNormalizationSql(
  rawTable: string,
  outputTable: string,
  columns: string[] | UsageColumnInfo[],
  sourceName: string,
  utilityTimeZone = ANALYZER_UTILITY_TIME_ZONE
): UsageNormalizationSql {
  const columnInfo = normalizeColumnInfo(columns);
  const sourceLiteral = sqlString(sourceName);
  const utilityTimeZoneLiteral = sqlString(utilityTimeZone);
  const timestampColumn = sqlIdentifier(requiredColumn(columnInfo, "timestamp_local").name);
  const usageColumn = sqlIdentifier(requiredColumn(columnInfo, "usage_kwh").name);
  const timestampLocalTextColumn = optionalColumn(columnInfo, "timestamp_local_text");
  const timestampInstantColumn = optionalColumn(columnInfo, "timestamp_instant");
  const timestampLocalTextExpr = timestampLocalTextColumn
    ? `NULLIF(TRIM(CAST(${sqlIdentifier(timestampLocalTextColumn.name)} AS VARCHAR)), '')`
    : `NULLIF(TRIM(CAST(${timestampColumn} AS VARCHAR)), '')`;
  const timestampInstantExpr = timestampInstantColumn
    ? `TRY_CAST(${sqlIdentifier(timestampInstantColumn.name)} AS TIMESTAMPTZ)`
    : `TRY_CAST(${timestampColumn} AS TIMESTAMPTZ)`;
  const qRaw = sqlIdentifier(rawTable);
  const qOutput = sqlIdentifier(outputTable);

  const siteColumn = optionalColumn(columnInfo, "site_name");
  function textField(name: string, fallback: string): string {
    const column = optionalColumn(columnInfo, name);
    return column ? `COALESCE(NULLIF(trim(CAST(${sqlIdentifier(column.name)} AS VARCHAR)), ''), ${sqlString(fallback)})` : sqlString(fallback);
  }
  const siteFields = siteColumn ? `${textField("site_name", "Unknown")} AS site_name,
    ${textField("item_number", "")} AS item_number, ${textField("meter_number", "")} AS meter_number,` : "";
  const partition = siteColumn ? "PARTITION BY site_name, meter_number " : "";
  const createTableSql = `
CREATE OR REPLACE TABLE ${qOutput} AS
WITH parsed AS (
  SELECT
    row_number() OVER () AS source_row,
    ${siteFields}
    ${timestampLocalTextExpr} AS timestamp_local_text,
    ${timestampInstantExpr} AS timestamp_instant,
    TRY_CAST(${usageColumn} AS DOUBLE) AS usage_raw
  FROM ${qRaw}
),
valid AS (
  SELECT
    *
  FROM parsed
  WHERE timestamp_local_text IS NOT NULL
    AND timestamp_instant IS NOT NULL
    AND usage_raw IS NOT NULL
),
localized AS (
  SELECT
    *,
    timezone(${utilityTimeZoneLiteral}, timestamp_instant) AS timestamp_local
  FROM valid
),
sequenced AS (
  SELECT
    *,
    COALESCE(
      lead(timestamp_instant) OVER (${partition}ORDER BY timestamp_instant, source_row),
      timestamp_instant + INTERVAL 1 HOUR
    ) AS timestamp_end_instant
  FROM localized
)
SELECT
  concat(timestamp_local_text, '-', CAST(source_row AS VARCHAR)) AS id,
  timestamp_local_text,
  timestamp_local,
  timestamp_instant,
  timezone(${utilityTimeZoneLiteral}, timestamp_end_instant) AS timestamp_end_local,
  timestamp_end_instant,
  ${siteColumn ? "site_name, item_number, meter_number, greatest(-usage_raw, 0) AS clipped_kwh," : ""}
  CAST(source_row AS INTEGER) AS interval_index,
  strftime(timestamp_local, '%Y-%m-%d') AS read_date,
  strftime(timestamp_local, '%H:%M') AS read_time,
  1 AS read_time_occurrence,
  GREATEST(usage_raw, 0) AS usage_kwh,
  ${sourceLiteral} AS source
FROM sequenced
ORDER BY timestamp_instant, source_row
`.trim();

  const statsSql = `
SELECT
  COUNT(*) FILTER (WHERE usage_raw < 0) AS negativeRowsClipped,
  COALESCE(SUM(CASE WHEN usage_raw < 0 THEN -usage_raw ELSE 0 END), 0) AS kwhClippedToZero
FROM (
  SELECT TRY_CAST(${usageColumn} AS DOUBLE) AS usage_raw FROM ${qRaw}
) stats
`.trim();

  const rowsSql = `
SELECT
  id,
  timestamp_local_text AS timestampLocal,
  interval_index AS intervalIndex,
  read_date AS readDate,
  read_time AS readTime,
  read_time_occurrence AS readTimeOccurrence,
  usage_kwh AS usageKwh,
  source
FROM ${qOutput}
ORDER BY timestamp_instant, interval_index
`.trim();

  return { createTableSql, statsSql, rowsSql };
}

function normalizeTimestamp(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  return String(value).trim();
}

export function normalizeUsageRows(
  rawRows: RawUsageRow[],
  sourceName = "Imported data",
  sourceKind: ImportResult["sourceKind"] = "csv"
): ImportResult {
  let negativeRowsClipped = 0;
  let kwhClippedToZero = 0;

  const rows = rawRows.flatMap((raw, index): UsageInterval[] => {
    const usageRaw = raw.usage_kwh;
    const usage = Number(usageRaw);
    if (!Number.isFinite(usage)) return [];

    const timestamp = normalizeTimestamp(raw.timestamp_local);
    if (!timestamp) return [];

    const clippedUsage = Math.max(usage, 0);
    if (usage < 0) {
      negativeRowsClipped += 1;
      kwhClippedToZero += -usage;
    }

    return [
      {
        id: `${timestamp}-${index + 1}`,
        timestampLocal: timestamp,
        intervalIndex: index + 1,
        readDate: timestamp.slice(0, 10),
        readTime: timestamp.slice(11, 16),
        readTimeOccurrence: 1,
        usageKwh: clippedUsage,
        source: sourceName
      }
    ];
  });

  rows.sort((a, b) => {
    const time = Date.parse(a.timestampLocal) - Date.parse(b.timestampLocal);
    return time || a.intervalIndex - b.intervalIndex;
  });

  return {
    rows,
    importedAt: new Date().toISOString(),
    sourceName,
    sourceKind,
    negativeRowsClipped,
    kwhClippedToZero
  };
}

export const SAMPLE_RAW_ROWS: RawUsageRow[] = [
  { timestamp_local: "2026-07-02T17:00:00-06:00", usage_kwh: 2.2 },
  { timestamp_local: "2026-07-02T18:00:00-06:00", usage_kwh: 1.4 },
  { timestamp_local: "2026-07-02T19:00:00-06:00", usage_kwh: 1.1 },
  { timestamp_local: "2026-07-02T20:00:00-06:00", usage_kwh: 1.0 },
  { timestamp_local: "2026-07-02T21:00:00-06:00", usage_kwh: 0.9 },
  { timestamp_local: "2026-07-02T22:00:00-06:00", usage_kwh: 2.6 },
  { timestamp_local: "2026-08-03T18:00:00-06:00", usage_kwh: 1.2 },
  { timestamp_local: "2026-08-03T23:00:00-06:00", usage_kwh: 4.3 },
  { timestamp_local: "2026-12-15T18:00:00-07:00", usage_kwh: 0.8 },
  { timestamp_local: "2026-12-15T23:00:00-07:00", usage_kwh: 3.1 }
];

function sampleCsvRow(row: RawUsageRow): string {
  const timestamp = String(row.timestamp_local);
  return `${timestamp},${row.usage_kwh}`;
}

export const SAMPLE_CSV = [
  "timestamp_local,usage_kwh",
  ...SAMPLE_RAW_ROWS.map(sampleCsvRow)
].join("\n");

export const SAMPLE_ROWS: UsageInterval[] = normalizeUsageRows(
  SAMPLE_RAW_ROWS,
  "Sample data",
  "sample"
).rows;
