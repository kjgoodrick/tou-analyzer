import { ImportResult, SavedImportSummary } from "./types";

const DB_NAME = "tou-analyzer";
const DB_VERSION = 1;
const STORE_NAME = "imports";
const CURRENT_KEY = "current";
const CURRENT_ID_KEY = "current-id";
const SUMMARY_INDEX_KEY = "saved-import-index";
const SAVED_IMPORT_PREFIX = "saved-import:";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE_NAME);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStore<T>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => Promise<T>
): Promise<T> {
  const db = await openDb();
  try {
    const transaction = db.transaction(STORE_NAME, mode);
    const completion = transactionDone(transaction);
    const result = await operation(transaction.objectStore(STORE_NAME));
    await completion;
    return result;
  } finally {
    db.close();
  }
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

function savedImportKey(id: string): string {
  return `${SAVED_IMPORT_PREFIX}${id}`;
}

function importIntervalCount(result: ImportResult): number {
  return result.usageSummary?.intervalCount ?? result.rows.length;
}

function defaultDisplayName(result: ImportResult): string {
  if (result.displayName?.trim()) return result.displayName.trim();
  if (result.sourceKind === "sample") return result.sourceName;
  if (result.sourceName?.trim()) return result.sourceName.trim();
  return "Imported usage data";
}

function savedSummary(result: ImportResult): SavedImportSummary {
  const id = result.id || newImportId();
  return {
    id,
    displayName: defaultDisplayName({ ...result, id }),
    sourceName: result.sourceName,
    sourceKind: result.sourceKind,
    importedAt: result.importedAt,
    intervalCount: result.sites?.reduce((sum, site) => sum + site.intervalCount, 0) ?? importIntervalCount(result),
    loadedStart: result.sites?.map(site => site.loadedStart).sort()[0] ?? result.usageSummary?.loadedStart,
    loadedEnd: result.sites?.map(site => site.loadedEnd).sort().at(-1) ?? result.usageSummary?.loadedEnd
  };
}

function normalizeImport(result: ImportResult): ImportResult {
  const id = result.id || newImportId();
  const displayName = defaultDisplayName({ ...result, id });
  const dataSource = result.dataSource
    ? { ...result.dataSource, displayName, loaded: false }
    : undefined;
  return {
    ...result,
    id,
    displayName,
    ...(dataSource ? { dataSource } : {})
  };
}

function validImport(result: ImportResult | null | undefined): result is ImportResult {
  if (!result) return false;
  if (result.sourceKind !== "csv" && result.sourceKind !== "parquet" && result.sourceKind !== "sample") return false;
  if ((result.sourceKind === "csv" || result.sourceKind === "parquet") && !result.dataSource?.file) return false;
  if (!result.dataSource) return false;
  return true;
}

function newImportId(): string {
  return `import-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export async function saveCurrentImport(result: ImportResult): Promise<ImportResult> {
  const saved = normalizeImport(result);
  await withStore("readwrite", async store => {
    const summaries = ((await requestResult(store.get(SUMMARY_INDEX_KEY))) as SavedImportSummary[] | undefined) ?? [];
    const summary = savedSummary(saved);
    const nextSummaries = [summary, ...summaries.filter(item => item.id !== summary.id)];
    await requestResult(store.put(saved, savedImportKey(summary.id)));
    await requestResult(store.put(nextSummaries, SUMMARY_INDEX_KEY));
    await requestResult(store.put(summary.id, CURRENT_ID_KEY));
    await requestResult(store.put(saved, CURRENT_KEY));
  });
  // Only the persisted copy needs to rebuild its database view on reload.
  if (saved.dataSource && result.dataSource?.loaded) saved.dataSource.loaded = true;
  return saved;
}

export async function loadCurrentImport(): Promise<ImportResult | null> {
  const result = await withStore("readonly", async store => {
    const currentId = (await requestResult(store.get(CURRENT_ID_KEY))) as string | undefined;
    if (currentId) {
      const saved = (await requestResult(store.get(savedImportKey(currentId)))) as ImportResult | undefined;
      if (saved) return saved;
    }
    return ((await requestResult(store.get(CURRENT_KEY))) as ImportResult | undefined) ?? null;
  });
  if (!validImport(result)) return null;
  return normalizeImport(result);
}

export async function clearCurrentImport(): Promise<void> {
  await withStore("readwrite", async store => {
    await requestResult(store.delete(CURRENT_KEY));
    await requestResult(store.delete(CURRENT_ID_KEY));
  });
}

export async function loadSavedImportSummaries(): Promise<SavedImportSummary[]> {
  return withStore("readonly", async store => {
    const summaries = ((await requestResult(store.get(SUMMARY_INDEX_KEY))) as SavedImportSummary[] | undefined) ?? [];
    return summaries;
  });
}

export async function loadSavedImport(id: string): Promise<ImportResult | null> {
  const result = await withStore("readonly", async store => {
    return ((await requestResult(store.get(savedImportKey(id)))) as ImportResult | undefined) ?? null;
  });
  if (!validImport(result)) return null;
  return normalizeImport(result);
}

export async function setCurrentImportId(id: string): Promise<void> {
  await withStore("readwrite", async store => {
    const result = ((await requestResult(store.get(savedImportKey(id)))) as ImportResult | undefined) ?? null;
    if (!validImport(result)) throw new Error("Saved import was not found.");
    await requestResult(store.put(id, CURRENT_ID_KEY));
    await requestResult(store.put(result, CURRENT_KEY));
  });
}

export async function renameSavedImport(id: string, displayName: string): Promise<ImportResult | null> {
  const nextName = displayName.trim();
  if (!nextName) throw new Error("Enter a name for this import.");
  return withStore("readwrite", async store => {
    const result = ((await requestResult(store.get(savedImportKey(id)))) as ImportResult | undefined) ?? null;
    if (!validImport(result)) throw new Error("Saved import was not found.");
    const renamed = normalizeImport({
      ...result,
      displayName: nextName,
      dataSource: result.dataSource ? { ...result.dataSource, displayName: nextName } : result.dataSource
    });
    const summaries = ((await requestResult(store.get(SUMMARY_INDEX_KEY))) as SavedImportSummary[] | undefined) ?? [];
    const nextSummaries = summaries.map(summary => summary.id === id ? { ...summary, displayName: nextName } : summary);
    await requestResult(store.put(renamed, savedImportKey(id)));
    await requestResult(store.put(nextSummaries, SUMMARY_INDEX_KEY));
    const currentId = (await requestResult(store.get(CURRENT_ID_KEY))) as string | undefined;
    if (currentId === id) await requestResult(store.put(renamed, CURRENT_KEY));
    return renamed;
  });
}

export async function deleteSavedImport(id: string): Promise<void> {
  await withStore("readwrite", async store => {
    const summaries = ((await requestResult(store.get(SUMMARY_INDEX_KEY))) as SavedImportSummary[] | undefined) ?? [];
    await requestResult(store.delete(savedImportKey(id)));
    await requestResult(store.put(summaries.filter(summary => summary.id !== id), SUMMARY_INDEX_KEY));
    const currentId = (await requestResult(store.get(CURRENT_ID_KEY))) as string | undefined;
    if (currentId === id) {
      await requestResult(store.delete(CURRENT_ID_KEY));
      await requestResult(store.delete(CURRENT_KEY));
    }
  });
}
