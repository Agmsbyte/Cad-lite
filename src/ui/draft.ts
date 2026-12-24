/** Kopia robocza. Pamięć localStorage mieści ok. 5 MB, więc rysunek z dużymi obrazami przechodzi do IndexedDB. */
const STORE = 'kopia';
const MOVED = 'indexeddb';

function run<T>(mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((done, fail) => {
    const open = indexedDB.open('cad-lite', 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => fail(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction(STORE, mode);
      const r = work(tx.objectStore(STORE));
      tx.oncomplete = () => { open.result.close(); done(r.result); };
      tx.onerror = tx.onabort = () => { open.result.close(); fail(tx.error); };
    };
  });
}

export async function keepDraft(key: string, text: string): Promise<void> {
  try {
    const moved = localStorage.getItem(key) === MOVED;
    localStorage.setItem(key, text);
    if (moved) await run('readwrite', (s) => s.delete(key));
  } catch {
    try {
      await run('readwrite', (s) => s.put(text, key));
      localStorage.setItem(key, MOVED);
    } catch { /* brak miejsca: zostaje zapis do pliku */ }
  }
}

/** stored to wartość z localStorage; zwraca właściwą treść. */
export async function fetchDraft(key: string, stored: string | null): Promise<string | null> {
  if (stored !== MOVED) return stored;
  try { return (await run('readonly', (s) => s.get(key) as IDBRequest<string | undefined>)) ?? null; } catch { return null; }
}
