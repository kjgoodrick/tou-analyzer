import { ImportResult } from "./types";

const DB_NAME = "tou-analyzer";
const DB_VERSION = 1;
const STORE_NAME = "imports";
const CURRENT_KEY = "current";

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

export async function saveCurrentImport(result: ImportResult): Promise<void> {
  await withStore("readwrite", async store => {
    await requestResult(store.put(result, CURRENT_KEY));
  });
}

export async function loadCurrentImport(): Promise<ImportResult | null> {
  const result = await withStore("readonly", async store => {
    return (await requestResult(store.get(CURRENT_KEY)) as ImportResult | undefined) ?? null;
  });
  if (result && result.sourceKind !== "csv" && result.sourceKind !== "parquet" && result.sourceKind !== "sample") {
    return null;
  }
  if (result && (result.sourceKind === "csv" || result.sourceKind === "parquet") && !result.dataSource?.file) {
    return null;
  }
  if (result && !result.dataSource) {
    return null;
  }
  if (result?.dataSource) {
    result.dataSource = { ...result.dataSource, loaded: false };
  }
  return result;
}

export async function clearCurrentImport(): Promise<void> {
  await withStore("readwrite", async store => {
    await requestResult(store.delete(CURRENT_KEY));
  });
}
