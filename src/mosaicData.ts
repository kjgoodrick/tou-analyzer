import * as vg from "@uwdata/vgplot";
import {
  buildUsageNormalizationSql,
  normalizeUsageRows,
  sqlIdentifier,
  sqlString,
  TABLE_USAGE,
  UsageColumnInfo
} from "./data";
import { utahSchedule1Holidays } from "./holidays";
import { ImportResult, MonthlyUsageAggregate, StoredUsageFile, UsageInterval, UsageSite, UsageSummary } from "./types";
import { ANALYZER_UTILITY_TIME_ZONE } from "./utilityConfig";

const RAW_USAGE_TABLE = "energy_usage_import_raw";
const HOLIDAY_TABLE = "utah_schedule_1_holidays";
const IMPORT_FILE_PREFIX = "tou-analyzer-import";
const CANONICAL_FILE_PREFIX = "tou-analyzer-canonical";
const LOAD_OBJECTS_BATCH_SIZE = 250;

let connectorPromise: Promise<ReturnType<typeof vg.wasmConnector>> | null = null;
let warmUsageDatabasePromise: Promise<void> | null = null;
const ensureUsageTablePromises = new WeakMap<ImportResult, Promise<void>>();

export { TABLE_USAGE };

interface ImportResultOptions {
  importedAt: string;
  sourceName: string;
  displayName?: string;
  sourceKind: ImportResult["sourceKind"];
  negativeRowsClipped: number;
  kwhClippedToZero: number;
  monthlyUsage: MonthlyUsageAggregate[];
  usageSummary: UsageSummary;
  file?: StoredUsageFile;
}

export async function connector(): Promise<ReturnType<typeof vg.wasmConnector>> {
  if (!connectorPromise) {
    connectorPromise = Promise.resolve(vg.wasmConnector());
    vg.coordinator().databaseConnector(await connectorPromise);
  }
  return connectorPromise;
}

export async function queryJson<T extends Record<string, unknown>>(sql: string): Promise<T[]> {
  const activeConnector = await connector();
  return activeConnector.query({ type: "json", sql }) as Promise<T[]>;
}

async function duckdb(): Promise<Awaited<ReturnType<ReturnType<typeof vg.wasmConnector>["getDuckDB"]>>> {
  return (await connector()).getDuckDB();
}

export async function execSql(sql: string | string[]): Promise<void> {
  await vg.coordinator().exec(Array.isArray(sql) ? sql : [sql]);
}

export async function warmUsageDatabase(): Promise<void> {
  if (!warmUsageDatabasePromise) {
    warmUsageDatabasePromise = queryJson("SELECT 1 AS ready")
      .then(() => undefined)
      .catch(error => {
        warmUsageDatabasePromise = null;
        throw error;
      });
  }
  return warmUsageDatabasePromise;
}

export async function loadObjectsTable(
  tableName: string,
  rows: Record<string, unknown>[],
  options: Record<string, unknown> = {}
): Promise<void> {
  await connector();
  if (rows.length <= LOAD_OBJECTS_BATCH_SIZE) {
    await execSql(vg.loadObjects(tableName, rows, { replace: true, ...options }));
    return;
  }

  const [firstChunk, ...rest] = objectBatches(rows);
  await execSql(vg.loadObjects(tableName, firstChunk, { replace: true, ...options }));
  const tempTable = `${tableName}_batch_insert`;
  for (const chunk of rest) {
    await execSql([
      vg.loadObjects(tempTable, chunk, { replace: true, ...options }),
      `INSERT INTO ${sqlIdentifier(tableName)} SELECT * FROM ${sqlIdentifier(tempTable)}`,
      `DROP TABLE IF EXISTS ${sqlIdentifier(tempTable)}`
    ]);
  }
}

function objectBatches(rows: Record<string, unknown>[]): Record<string, unknown>[][] {
  const batches: Record<string, unknown>[][] = [];
  for (let index = 0; index < rows.length; index += LOAD_OBJECTS_BATCH_SIZE) {
    batches.push(rows.slice(index, index + LOAD_OBJECTS_BATCH_SIZE));
  }
  return batches;
}

async function tableColumns(tableName: string): Promise<UsageColumnInfo[]> {
  const rows = await queryJson<{ name: string; type?: string }>(`PRAGMA table_info('${tableName.replaceAll("'", "''")}')`);
  return rows.map(row => ({ name: String(row.name), type: row.type ? String(row.type) : undefined }));
}

async function relationKind(tableName: string): Promise<string | null> {
  const [row] = await queryJson<{ table_type: string }>(`
SELECT table_type
FROM information_schema.tables
WHERE table_schema = 'main' AND table_name = ${sqlString(tableName)}
LIMIT 1
`.trim());
  return row?.table_type ? String(row.table_type).toUpperCase() : null;
}

async function dropRelation(tableName: string): Promise<void> {
  const kind = await relationKind(tableName);
  if (!kind) return;
  if (kind.includes("VIEW")) {
    await execSql(`DROP VIEW IF EXISTS ${sqlIdentifier(tableName)}`);
  } else {
    await execSql(`DROP TABLE IF EXISTS ${sqlIdentifier(tableName)}`);
  }
}

function safeImportFileName(file: StoredUsageFile): string {
  const extension = file.kind === "parquet" ? "parquet" : "csv";
  return `${IMPORT_FILE_PREFIX}-${Date.now()}-${Math.random().toString(36).slice(2)}.${extension}`;
}

function safeNameSegment(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "usage";
}

function compactDate(value: string | undefined): string | null {
  if (!value) return null;
  const date = value.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null;
}

function safeCanonicalFileName(sourceName: string, usageSummary?: Pick<UsageSummary, "loadedStart" | "loadedEnd">): string {
  const base = sourceName
    ? safeNameSegment(sourceName)
    : "usage";
  const start = compactDate(usageSummary?.loadedStart);
  const end = compactDate(usageSummary?.loadedEnd);
  const dateRange = start && end ? `${start}-to-${end}` : new Date().toISOString().slice(0, 10);
  const importedAt = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "z");
  return `${CANONICAL_FILE_PREFIX}-${base}-${dateRange}-${importedAt}.parquet`;
}

function importKind(file: File): StoredUsageFile["kind"] {
  return file.name.toLowerCase().endsWith(".parquet") ? "parquet" : "csv";
}

async function storedUsageFileFromFile(file: File): Promise<StoredUsageFile> {
  return {
    name: file.name,
    kind: importKind(file),
    bytes: await file.arrayBuffer(),
    mimeType: file.type || undefined
  };
}

async function registerFile(file: StoredUsageFile): Promise<string> {
  const fileName = safeImportFileName(file);
  const db = await duckdb();
  await db.dropFile(fileName).catch(() => undefined);
  if (file.kind === "parquet") {
    await db.registerFileBuffer(fileName, new Uint8Array(file.bytes.slice(0)));
  } else {
    await db.registerFileText(fileName, new TextDecoder().decode(file.bytes));
  }
  return fileName;
}

async function loadRawFileTable(file: StoredUsageFile): Promise<string> {
  const fileName = await registerFile(file);
  const load = file.kind === "parquet"
    ? vg.loadParquet(RAW_USAGE_TABLE, fileName, { replace: true, select: ["*"] })
    : vg.loadCSV(RAW_USAGE_TABLE, fileName, { all_varchar: true, header: true, replace: true, select: ["*"] });
  await execSql(load);
  return fileName;
}

async function createNormalizedUsageTableFromFile(file: StoredUsageFile): Promise<{
  statsSql: string;
  registeredFileName: string;
  sites?: UsageSite[];
}> {
  const registeredFileName = await loadRawFileTable(file);
  const columns = await tableColumns(RAW_USAGE_TABLE);
  const { createTableSql, statsSql } = buildUsageNormalizationSql(
    RAW_USAGE_TABLE,
    TABLE_USAGE,
    columns,
    file.name
  );
  await dropRelation(TABLE_USAGE);
  await execSql(createTableSql);
  const sites = columns.some(col => col.name.toLowerCase() === "site_name")
    ? await queryJson<UsageSite & Record<string, unknown>>(`SELECT site_name, meter_number,
        first(item_number ORDER BY timestamp_instant DESC, interval_index DESC) AS item_number,
        CAST(count(*) AS INTEGER) AS "intervalCount",
        strftime(min(timestamp_local), '%Y-%m-%dT%H:%M:%S') AS "loadedStart",
        strftime(max(timestamp_local), '%Y-%m-%dT%H:%M:%S') AS "loadedEnd",
        CAST(count(*) FILTER (WHERE clipped_kwh > 0) AS INTEGER) AS "negativeRowsClipped",
        sum(clipped_kwh) AS "kwhClippedToZero"
      FROM ${sqlIdentifier(TABLE_USAGE)} GROUP BY site_name, meter_number
      ORDER BY site_name = 'Unknown', site_name, meter_number`)
    : undefined;
  return { statsSql, registeredFileName, sites };
}

function numberFromStat(value: unknown): number {
  const numeric = Number(value ?? 0);
  return Number.isFinite(numeric) ? numeric : 0;
}

async function clippedUsageStats(statsSql: string): Promise<{
  negativeRowsClipped: number;
  kwhClippedToZero: number;
}> {
  const [stats] = await queryJson<{
    negativeRowsClipped: number;
    kwhClippedToZero: number;
  }>(statsSql);

  return {
    negativeRowsClipped: numberFromStat(stats?.negativeRowsClipped),
    kwhClippedToZero: numberFromStat(stats?.kwhClippedToZero)
  };
}

function importResultFromUsageTable(options: ImportResultOptions): ImportResult {
  const {
    importedAt,
    sourceName,
    displayName,
    sourceKind,
    negativeRowsClipped,
    kwhClippedToZero,
    monthlyUsage,
    usageSummary,
    file
  } = options;

  return {
    rows: [],
    importedAt,
    sourceName,
    displayName,
    sourceKind,
    negativeRowsClipped,
    kwhClippedToZero,
    monthlyUsage,
    usageSummary,
    dataSource: {
      tableName: TABLE_USAGE,
      sourceName,
      displayName,
      sourceKind,
      importedAt,
      rowCount: usageSummary.intervalCount,
      loaded: true,
      ...(file ? { file } : {})
    }
  };
}

function bytesToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

async function registerHolidayTableForUsage(): Promise<void> {
  const [bounds] = await queryJson<{ startYear: number; endYear: number }>(`
SELECT
  min(year(timestamp_local)) AS startYear,
  max(year(timestamp_local)) AS endYear
FROM ${sqlIdentifier(TABLE_USAGE)}
`.trim());
  const startYear = Number(bounds?.startYear);
  const endYear = Number(bounds?.endYear);
  if (!Number.isInteger(startYear) || !Number.isInteger(endYear)) {
    await loadObjectsTable(HOLIDAY_TABLE, [{ date_key: "0000-00-00" }], { replace: true });
    return;
  }

  const holidays = new Set<string>();
  for (let year = startYear; year <= endYear; year += 1) {
    for (const day of utahSchedule1Holidays(year)) holidays.add(day);
  }
  const rows = [...holidays].sort().map(date_key => ({ date_key }));
  await loadObjectsTable(HOLIDAY_TABLE, rows.length ? rows : [{ date_key: "0000-00-00" }], { replace: true });
}

async function usageMetricsFromTable(): Promise<{
  monthlyUsage: MonthlyUsageAggregate[];
  usageSummary: UsageSummary;
}> {
  await registerHolidayTableForUsage();
  const monthlyUsageRows = await queryJson<Record<string, unknown>>(`
WITH usage AS (
  SELECT
    timestamp_local,
    usage_kwh,
    strftime(timestamp_local, '%Y-%m') AS month,
    strftime(timestamp_local, '%Y-%m-%d') AS date_key,
    CAST(strftime(timestamp_local, '%w') AS INTEGER) AS weekday,
    hour(timestamp_local) + minute(timestamp_local) / 60.0 AS decimal_hour
  FROM ${sqlIdentifier(TABLE_USAGE)}
),
classified AS (
  SELECT
    usage.*,
    decimal_hour >= 18
      AND decimal_hour < 22
      AND weekday BETWEEN 1 AND 5
      AND holidays.date_key IS NULL AS is_on_peak
  FROM usage
  LEFT JOIN ${sqlIdentifier(HOLIDAY_TABLE)} holidays USING (date_key)
)
SELECT
  month,
  COUNT(DISTINCT date_key) AS "daysWithData",
  GREATEST(
    0,
    day(last_day(CAST(month || '-01' AS DATE))) - COUNT(DISTINCT date_key)
  ) AS "missingDays",
  CAST(ROUND(SUM(usage_kwh), 6) AS DOUBLE) AS "totalKwh",
  CAST(ROUND(SUM(CASE WHEN is_on_peak THEN usage_kwh ELSE 0 END), 6) AS DOUBLE) AS "onPeakKwh",
  CAST(ROUND(SUM(CASE WHEN is_on_peak THEN 0 ELSE usage_kwh END), 6) AS DOUBLE) AS "offPeakKwh"
FROM classified
GROUP BY month
ORDER BY month
`.trim());
  const [summary] = await queryJson<Record<string, unknown>>(`
WITH usage AS (
  SELECT
    timestamp_local,
    usage_kwh,
    strftime(timestamp_local, '%Y-%m-%d') AS date_key,
    CAST(strftime(timestamp_local, '%w') AS INTEGER) AS weekday,
    hour(timestamp_local) + minute(timestamp_local) / 60.0 AS decimal_hour
  FROM ${sqlIdentifier(TABLE_USAGE)}
),
classified AS (
  SELECT
    usage.*,
    decimal_hour >= 18
      AND decimal_hour < 22
      AND weekday BETWEEN 1 AND 5
      AND holidays.date_key IS NULL AS is_on_peak
  FROM usage
  LEFT JOIN ${sqlIdentifier(HOLIDAY_TABLE)} holidays USING (date_key)
)
SELECT
  strftime(min(timestamp_local), '%Y-%m-%dT%H:%M:%S') AS "loadedStart",
  strftime(max(timestamp_local), '%Y-%m-%dT%H:%M:%S') AS "loadedEnd",
  COUNT(*) AS "intervalCount",
  CAST(ROUND(SUM(usage_kwh), 6) AS DOUBLE) AS "totalKwh",
  CAST(ROUND(SUM(CASE WHEN is_on_peak THEN usage_kwh ELSE 0 END), 6) AS DOUBLE) AS "onPeakKwh",
  CAST(ROUND(SUM(CASE WHEN is_on_peak THEN 0 ELSE usage_kwh END), 6) AS DOUBLE) AS "offPeakKwh"
FROM classified
`.trim());
  await dropRelation(HOLIDAY_TABLE);
  return {
    monthlyUsage: monthlyUsageRows.map(row => ({
      month: String(row.month),
      totalKwh: Number(row.totalKwh),
      onPeakKwh: Number(row.onPeakKwh),
      offPeakKwh: Number(row.offPeakKwh),
      daysWithData: Number(row.daysWithData),
      missingDays: Number(row.missingDays)
    })),
    usageSummary: {
      loadedStart: String(summary.loadedStart),
      loadedEnd: String(summary.loadedEnd),
      intervalCount: Number(summary.intervalCount),
      totalKwh: Number(summary.totalKwh),
      onPeakKwh: Number(summary.onPeakKwh),
      offPeakKwh: Number(summary.offPeakKwh)
    }
  };
}

async function writeCanonicalParquet(sourceName: string, usageSummary?: Pick<UsageSummary, "loadedStart" | "loadedEnd">): Promise<StoredUsageFile> {
  const fileName = safeCanonicalFileName(sourceName, usageSummary);
  await execSql(`COPY ${sqlIdentifier(TABLE_USAGE)} TO ${sqlString(fileName)} (FORMAT PARQUET)`);
  const db = await duckdb();
  const bytes = await db.copyFileToBuffer(fileName);
  await db.dropFile(fileName).catch(() => undefined);
  return {
    name: fileName,
    kind: "parquet",
    bytes: bytesToArrayBuffer(bytes),
    mimeType: "application/vnd.apache.parquet",
    canonical: true
  };
}

const registeredCanonicalFiles = new WeakMap<StoredUsageFile, string>();

async function loadCanonicalUsageView(file: StoredUsageFile, site?: UsageSite): Promise<void> {
  const fileName = registeredCanonicalFiles.get(file) ?? await registerFile(file);
  registeredCanonicalFiles.set(file, fileName);
  await dropRelation(TABLE_USAGE);
  await execSql(`
CREATE VIEW ${sqlIdentifier(TABLE_USAGE)} AS
SELECT
  CAST(id AS VARCHAR) AS id,
  CAST(timestamp_local_text AS VARCHAR) AS timestamp_local_text,
  CAST(timestamp_instant AS TIMESTAMPTZ) AS timestamp_instant,
  timezone(${sqlString(ANALYZER_UTILITY_TIME_ZONE)}, CAST(timestamp_instant AS TIMESTAMPTZ)) AS timestamp_local,
  CAST(timestamp_end_instant AS TIMESTAMPTZ) AS timestamp_end_instant,
  timezone(${sqlString(ANALYZER_UTILITY_TIME_ZONE)}, CAST(timestamp_end_instant AS TIMESTAMPTZ)) AS timestamp_end_local,
  CAST(interval_index AS INTEGER) AS interval_index,
  CAST(read_date AS VARCHAR) AS read_date,
  CAST(read_time AS VARCHAR) AS read_time,
  CAST(read_time_occurrence AS INTEGER) AS read_time_occurrence,
  CAST(usage_kwh AS DOUBLE) AS usage_kwh,
  CAST(source AS VARCHAR) AS source
FROM read_parquet(${sqlString(fileName)})
${site ? `WHERE site_name = ${sqlString(site.site_name)} AND meter_number = ${sqlString(site.meter_number)}` : ""}
`.trim());
}

export async function importUsageFile(file: File, options: { displayName?: string } = {}): Promise<ImportResult> {
  if (!file.name.toLowerCase().endsWith(".csv") && !file.name.toLowerCase().endsWith(".parquet")) {
    throw new Error("Choose a CSV or Parquet usage file.");
  }

  await warmUsageDatabase();
  const storedFile = await storedUsageFileFromFile(file);
  return importStoredFile(storedFile, options.displayName?.trim() || file.name);
}

async function importStoredFile(storedFile: StoredUsageFile, displayName: string): Promise<ImportResult> {
  const { statsSql, registeredFileName, sites } = await createNormalizedUsageTableFromFile(storedFile);
  const firstSite = sites?.[0];
  const stats = firstSite ?? await clippedUsageStats(statsSql);
  const singleStreamMetrics = firstSite ? undefined : await usageMetricsFromTable();
  const coverage = sites?.length ? {
    loadedStart: sites.map(site => site.loadedStart).sort()[0],
    loadedEnd: sites.map(site => site.loadedEnd).sort().at(-1)!
  } : singleStreamMetrics?.usageSummary;
  const canonicalFile = await writeCanonicalParquet(displayName, coverage);
  await dropRelation(RAW_USAGE_TABLE);
  await (await duckdb()).dropFile(registeredFileName).catch(() => undefined);
  await loadCanonicalUsageView(canonicalFile, firstSite);
  const metrics = singleStreamMetrics ?? await usageMetricsFromTable();
  const result = importResultFromUsageTable({
    importedAt: new Date().toISOString(), sourceName: storedFile.name, sourceKind: storedFile.kind,
    displayName, ...stats, ...metrics, file: canonicalFile
  });
  return firstSite ? {...result, sites, selectedSite: 0} : result;
}

export async function selectUsageSite(result: ImportResult, index: number): Promise<ImportResult> {
  const site = result.sites?.[index];
  const dataSource = result.dataSource;
  const file = dataSource?.file;
  if (!site || !file || !dataSource) throw new Error("The selected site is unavailable.");
  // Charts can still be restoring the previous site when the first change arrives.
  // Wait for that shared initialization before replacing the same DuckDB view.
  await ensureUsageTable(result);
  await loadCanonicalUsageView(file, site);
  const metrics = await usageMetricsFromTable();
  return {
    ...result,
    ...metrics,
    selectedSite: index,
    negativeRowsClipped: site.negativeRowsClipped,
    kwhClippedToZero: site.kwhClippedToZero,
    dataSource: { ...dataSource, loaded: true, rowCount: metrics.usageSummary.intervalCount }
  };
}

export async function importExtensionUsageCsv(
  text: string,
  sourceName: string,
  mimeType = "text/csv",
  options: { displayName?: string } = {}
): Promise<ImportResult> {
  const encoded = new TextEncoder().encode(text);
  const csvFile: StoredUsageFile = {
    name: sourceName,
    kind: "csv",
    bytes: bytesToArrayBuffer(encoded),
    mimeType
  };
  return importStoredFile(csvFile, options.displayName?.trim() || "Utility Energy Downloader import");
}

export async function importSampleUsageObjects(
  rawRows: Record<string, unknown>[],
  sourceName: string
): Promise<ImportResult> {
  const result = normalizeUsageRows(rawRows, sourceName, "sample");
  await loadUsageRowsTable(result.rows, sourceName);
  const { monthlyUsage, usageSummary } = await usageMetricsFromTable();
  return {
    ...result,
    monthlyUsage,
    usageSummary,
    dataSource: {
      tableName: TABLE_USAGE,
      sourceName,
      sourceKind: "sample",
      importedAt: result.importedAt,
      rowCount: usageSummary.intervalCount,
      loaded: true
    }
  };
}

export async function ensureUsageTable(result: ImportResult): Promise<void> {
  if (result.dataSource?.tableName === TABLE_USAGE && result.dataSource.loaded) return;
  const existing = ensureUsageTablePromises.get(result);
  if (existing) return existing;
  const pending = ensureUsageTableUncached(result)
    .finally(() => {
      ensureUsageTablePromises.delete(result);
    });
  ensureUsageTablePromises.set(result, pending);
  return pending;
}

async function ensureUsageTableUncached(result: ImportResult): Promise<void> {
  if (result.dataSource?.file) {
    if (result.dataSource.file.canonical) {
      await loadCanonicalUsageView(result.dataSource.file, result.sites?.[result.selectedSite ?? 0]);
      result.dataSource = {
        ...result.dataSource,
        tableName: TABLE_USAGE,
        loaded: true
      };
      return;
    }
    await createNormalizedUsageTableFromFile(result.dataSource.file);
    result.dataSource = {
      ...result.dataSource,
      tableName: TABLE_USAGE,
      loaded: true
    };
    return;
  }
  if (result.dataSource?.sourceKind === "sample") {
    await loadUsageRowsTable(result.rows, result.sourceName);
    result.dataSource = {
      ...result.dataSource,
      tableName: TABLE_USAGE,
      loaded: true
    };
    return;
  }
  throw new Error("Saved usage data is missing its source file. Re-import the CSV or Parquet file.");
}

export async function loadUsageRowsTable(rows: UsageInterval[], sourceName: string): Promise<void> {
  const sorted = [...rows].sort((a, b) => Date.parse(a.timestampLocal) - Date.parse(b.timestampLocal));
  const intervalMs = typicalIntervalMs(sorted);
  const data = sorted.map(row => ({
    id: row.id,
    timestamp_local_text: row.timestampLocal,
    timestamp_instant_text: row.timestampLocal,
    timestamp_end_instant_text: addMillisToInstantTimestamp(row.timestampLocal, intervalMs),
    interval_index: row.intervalIndex,
    read_date: row.readDate,
    read_time: row.readTime,
    read_time_occurrence: row.readTimeOccurrence,
    usage_kwh: row.usageKwh,
    source: row.source ?? sourceName
  }));
  await dropRelation(TABLE_USAGE);
  await loadObjectsTable(TABLE_USAGE, data, {
    select: [
      "id",
      "timestamp_local_text",
      "CAST(timestamp_instant_text AS TIMESTAMPTZ) AS timestamp_instant",
      `timezone(${sqlString(ANALYZER_UTILITY_TIME_ZONE)}, CAST(timestamp_instant_text AS TIMESTAMPTZ)) AS timestamp_local`,
      "CAST(timestamp_end_instant_text AS TIMESTAMPTZ) AS timestamp_end_instant",
      `timezone(${sqlString(ANALYZER_UTILITY_TIME_ZONE)}, CAST(timestamp_end_instant_text AS TIMESTAMPTZ)) AS timestamp_end_local`,
      "CAST(interval_index AS INTEGER) AS interval_index",
      "read_date",
      "read_time",
      "CAST(read_time_occurrence AS INTEGER) AS read_time_occurrence",
      "CAST(usage_kwh AS DOUBLE) AS usage_kwh",
      "source"
    ]
  });
}

function rowFromQuery(row: Record<string, unknown>): UsageInterval {
  return {
    id: String(row.id),
    timestampLocal: String(row.timestampLocal),
    intervalIndex: Number(row.intervalIndex),
    readDate: row.readDate === null || row.readDate === undefined ? null : String(row.readDate),
    readTime: row.readTime === null || row.readTime === undefined ? null : String(row.readTime),
    readTimeOccurrence: Number(row.readTimeOccurrence),
    usageKwh: Number(row.usageKwh),
    source: row.source === null || row.source === undefined ? undefined : String(row.source)
  };
}

function typicalIntervalMs(rows: UsageInterval[]): number {
  const diffs: number[] = [];
  for (let index = 1; index < rows.length; index += 1) {
    const previous = Date.parse(rows[index - 1].timestampLocal);
    const current = Date.parse(rows[index].timestampLocal);
    const diff = current - previous;
    if (diff > 0 && diff <= 6 * 60 * 60 * 1000) diffs.push(diff);
  }
  if (!diffs.length) return 60 * 60 * 1000;
  diffs.sort((a, b) => a - b);
  return diffs[Math.floor(diffs.length / 2)];
}

function addMillisToInstantTimestamp(value: string, millis: number): string {
  const date = new Date(value);
  date.setTime(date.getTime() + millis);
  return date.toISOString();
}
