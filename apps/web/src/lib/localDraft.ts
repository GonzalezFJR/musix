// Borrador local del editor sin cuenta (/editor). Vive en IndexedDB, dentro del
// navegador: nunca se envía al servidor. Se usa IndexedDB y no localStorage
// porque una partitura multipista en JSON supera con facilidad sus ~5 MB.

const DB_NAME = "musix-guest";
const STORE = "drafts";
const KEY = "current";

export interface LocalDraft {
  score: Record<string, unknown>;
  savedAt: string;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(mode: IDBTransactionMode, op: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = op(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function loadDraft(): Promise<LocalDraft | null> {
  return (await run<LocalDraft | undefined>("readonly", (s) => s.get(KEY))) ?? null;
}

export async function saveDraft(score: Record<string, unknown>): Promise<LocalDraft> {
  const draft: LocalDraft = { score, savedAt: new Date().toISOString() };
  await run("readwrite", (s) => s.put(draft, KEY));
  return draft;
}

export async function clearDraft(): Promise<void> {
  await run("readwrite", (s) => s.delete(KEY));
}
