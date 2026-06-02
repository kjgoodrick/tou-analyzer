import { beforeEach, describe, expect, it, vi } from "vitest";
import { importExtensionUsageCsv, loadUsageRowsTable, queryJson } from "../src/mosaicData";

type RelationKind = "BASE TABLE" | "VIEW";

const mockVgplot = vi.hoisted(() => {
  const relations = new Map<string, RelationKind>();
  const objectLoads: Array<{ tableName: string; rows: Record<string, unknown>[] }> = [];
  let activeUsageRows = 0;
  let registeredCsvRows = 0;

  function relationForTableSql(sql: string): string | null {
    const match = sql.match(/table_name\s*=\s*'([^']+)'/i);
    return match?.[1] ?? null;
  }

  function tableInfoRows(sql: string): Array<Record<string, unknown>> {
    const match = sql.match(/PRAGMA table_info\('([^']+)'\)/i);
    if (match?.[1] !== "energy_usage_import_raw") return [];
    return [
      { name: "timestamp_local", type: "VARCHAR" },
      { name: "usage_kwh", type: "DOUBLE" }
    ];
  }

  async function query({ sql }: { sql: string }): Promise<Array<Record<string, unknown>>> {
    if (/PRAGMA table_info/i.test(sql)) return tableInfoRows(sql);
    if (/information_schema\.tables/i.test(sql)) {
      const tableName = relationForTableSql(sql);
      const tableType = tableName ? relations.get(tableName) : undefined;
      return tableType ? [{ table_type: tableType }] : [];
    }
    if (/COUNT\(\*\) AS intervalCount/i.test(sql)) return [{ intervalCount: activeUsageRows }];
    if (/negativeRowsClipped/i.test(sql)) return [{ negativeRowsClipped: 0, kwhClippedToZero: 0 }];
    if (/min\(year\(timestamp_local\)\)/i.test(sql)) return [{ startYear: 2026, endYear: 2026 }];
    if (/GROUP BY month/i.test(sql)) {
      return [{
        month: "2026-05",
        daysWithData: 1,
        missingDays: 30,
        totalKwh: 3.25,
        onPeakKwh: 0,
        offPeakKwh: 3.25
      }];
    }
    if (/"loadedStart"/i.test(sql)) {
      return [{
        loadedStart: "2026-05-25T00:00:00",
        loadedEnd: "2026-05-25T01:00:00",
        intervalCount: activeUsageRows,
        totalKwh: 3.25,
        onPeakKwh: 0,
        offPeakKwh: 3.25
      }];
    }
    if (/SELECT 1 AS ready/i.test(sql)) return [{ ready: 1 }];
    return [];
  }

  async function exec(sqlStatements: string[]): Promise<void> {
    for (const sql of sqlStatements) {
      if (/^MOCK_LOAD_CSV energy_usage_import_raw\b/.test(sql)) {
        relations.set("energy_usage_import_raw", "BASE TABLE");
      } else if (/^MOCK_LOAD_OBJECTS\b/.test(sql)) {
        const index = Number(sql.split(" ").at(-1));
        const load = objectLoads[index];
        if (!load) throw new Error(`Missing mock object load ${index}`);
        if (relations.get(load.tableName) === "VIEW") {
          throw new Error(`Catalog Error: Existing object ${load.tableName} is of type View, trying to replace with type Table`);
        }
        relations.set(load.tableName, "BASE TABLE");
        if (load.tableName === "energy_usage") activeUsageRows = load.rows.length;
      } else if (/^CREATE OR REPLACE TABLE "energy_usage"/.test(sql)) {
        if (relations.get("energy_usage") === "VIEW") {
          throw new Error("Catalog Error: Existing object energy_usage is of type View, trying to replace with type Table");
        }
        relations.set("energy_usage", "BASE TABLE");
        activeUsageRows = registeredCsvRows;
      } else if (/^CREATE VIEW "energy_usage"/.test(sql)) {
        relations.set("energy_usage", "VIEW");
      } else if (/^DROP VIEW IF EXISTS "([^"]+)"/.test(sql)) {
        relations.delete(sql.match(/^DROP VIEW IF EXISTS "([^"]+)"/)?.[1] ?? "");
      } else if (/^DROP TABLE IF EXISTS "([^"]+)"/.test(sql)) {
        relations.delete(sql.match(/^DROP TABLE IF EXISTS "([^"]+)"/)?.[1] ?? "");
      }
    }
  }

  const db = {
    copyFileToBuffer: vi.fn(async () => new Uint8Array([1, 2, 3])),
    dropFile: vi.fn(async () => undefined),
    registerFileBuffer: vi.fn(async () => undefined),
    registerFileText: vi.fn(async (_fileName: string, text: string) => {
      registeredCsvRows = Math.max(0, text.trim().split(/\r?\n/).length - 1);
    })
  };

  const connector = {
    getDuckDB: vi.fn(async () => db),
    query: vi.fn(query)
  };

  const coordinator = {
    databaseConnector: vi.fn(),
    exec: vi.fn(exec)
  };

  return {
    connector,
    coordinator,
    objectLoads,
    reset() {
      activeUsageRows = 0;
      registeredCsvRows = 0;
      relations.clear();
      objectLoads.length = 0;
      vi.clearAllMocks();
    }
  };
});

vi.mock("@uwdata/vgplot", () => ({
  coordinator: () => mockVgplot.coordinator,
  loadCSV: (tableName: string) => `MOCK_LOAD_CSV ${tableName}`,
  loadObjects: (tableName: string, rows: Record<string, unknown>[]) => {
    const index = mockVgplot.objectLoads.push({ tableName, rows }) - 1;
    return `MOCK_LOAD_OBJECTS ${tableName} ${index}`;
  },
  loadParquet: (tableName: string) => `MOCK_LOAD_PARQUET ${tableName}`,
  wasmConnector: () => mockVgplot.connector
}));

const CSV_ONE = [
  "timestamp_local,usage_kwh",
  "2026-05-25T00:00:00-06:00,1.5",
  "2026-05-25T01:00:00-06:00,1.75"
].join("\n");

const CSV_TWO = [
  "timestamp_local,usage_kwh",
  "2026-06-01T00:00:00-06:00,2.5",
  "2026-06-01T01:00:00-06:00,2.75"
].join("\n");

describe("DuckDB-backed usage imports", () => {
  beforeEach(() => {
    mockVgplot.reset();
  });

  it("can normalize a CSV import after a canonical Parquet view is active", async () => {
    await importExtensionUsageCsv(CSV_ONE, "first.csv");

    const result = await importExtensionUsageCsv(CSV_TWO, "second.csv");

    expect(result.usageSummary?.intervalCount).toBe(2);
  });

  it("can load object-backed usage rows after a canonical Parquet view is active", async () => {
    await importExtensionUsageCsv(CSV_ONE, "canonical.csv");

    await loadUsageRowsTable([
      {
        id: "sample-1",
        timestampLocal: "2026-07-01T00:00:00-06:00",
        intervalIndex: 1,
        readDate: "2026-07-01",
        readTime: "00:00",
        readTimeOccurrence: 1,
        usageKwh: 3.25,
        source: "sample"
      }
    ], "sample");

    const [row] = await queryJson<{ intervalCount: number }>("SELECT COUNT(*) AS intervalCount FROM \"energy_usage\"");
    expect(row?.intervalCount).toBe(1);
  });
});
