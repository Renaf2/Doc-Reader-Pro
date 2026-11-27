// Stockage local : IndexedDB (documents + métadonnées), localStorage (réglages). Rien ne sort de l'appareil.
export type Bookmark = { id: string; label: string; pos: number; page?: number; sheet?: number; row?: number; ts: number };

export type DocMeta = {
  id: string;
  sig: string;
  name: string;
  ext: string;
  size: number;
  addedAt: number;
  openedAt: number;
  fav: boolean;
  /** progression de lecture 0..1 */
  pos: number;
  page?: number;
  pages?: number;
  zoom?: number;
  sheet?: number;
  row?: number;
  bookmarks: Bookmark[];
};

export type Settings = {
  theme: "auto" | "light" | "sepia" | "dark" | "black";
  lang: "auto" | "fr" | "en";
  fontSize: number;
  font: "serif" | "sans" | "mono";
  lineHeight: number;
  margins: "narrow" | "normal" | "wide";
  keepAwake: boolean;
  pdfInvert: boolean;
  sort: "recent" | "name" | "size" | "added";
  filter: "all" | "fav" | "pdf" | "word" | "excel" | "ppt" | "text";
};

export const DEFAULTS: Settings = {
  theme: "auto",
  lang: "auto",
  fontSize: 110,
  font: "serif",
  lineHeight: 1.6,
  margins: "normal",
  keepAwake: true,
  pdfInvert: true,
  sort: "recent",
  filter: "all",
};

let settings: Settings = { ...DEFAULTS };
try {
  const raw = localStorage.getItem("docreader.settings");
  if (raw) settings = { ...DEFAULTS, ...JSON.parse(raw) };
} catch {
  /* stockage indisponible */
}

const listeners = new Set<() => void>();
export const getSettings = () => settings;
export function setSettings(patch: Partial<Settings>) {
  settings = { ...settings, ...patch };
  try {
    localStorage.setItem("docreader.settings", JSON.stringify(settings));
  } catch {
    /* ignoré */
  }
  listeners.forEach((l) => l());
}
export function onSettings(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// ---------- IndexedDB ----------
const DB_NAME = "docreader-pro";
let dbPromise: Promise<IDBDatabase | null> | null = null;
const memMeta = new Map<string, DocMeta>();
const memBlobs = new Map<string, Blob>();

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore("docs", { keyPath: "id" });
        db.createObjectStore("blobs");
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function wrap<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((res, rej) => {
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error);
  });
}

export async function listDocs(): Promise<DocMeta[]> {
  const db = await openDb();
  if (!db) return [...memMeta.values()];
  const all = await wrap(db.transaction("docs").objectStore("docs").getAll() as IDBRequest<DocMeta[]>);
  const merged = new Map(all.map((d) => [d.id, d]));
  for (const [id, d] of memMeta) if (!merged.has(id)) merged.set(id, d);
  return [...merged.values()];
}

export async function getMeta(id: string): Promise<DocMeta | undefined> {
  const db = await openDb();
  if (!db) return memMeta.get(id);
  return (await wrap(db.transaction("docs").objectStore("docs").get(id) as IDBRequest<DocMeta | undefined>)) ?? memMeta.get(id);
}

export async function putMeta(meta: DocMeta): Promise<void> {
  const db = await openDb();
  if (!db || memBlobs.has(meta.id)) {
    memMeta.set(meta.id, meta);
    return;
  }
  try {
    const tx = db.transaction("docs", "readwrite");
    tx.objectStore("docs").put(meta);
    await txDone(tx);
  } catch {
    memMeta.set(meta.id, meta);
  }
}

export async function patchMeta(id: string, patch: Partial<DocMeta>): Promise<DocMeta | undefined> {
  const cur = await getMeta(id);
  if (!cur) return undefined;
  const next = { ...cur, ...patch };
  await putMeta(next);
  return next;
}

export async function getBlob(id: string): Promise<Blob | undefined> {
  const mem = memBlobs.get(id);
  if (mem) return mem;
  const db = await openDb();
  if (!db) return undefined;
  return (await wrap(db.transaction("blobs").objectStore("blobs").get(id) as IDBRequest<Blob | undefined>)) ?? undefined;
}

/** Enregistre le fichier ; renvoie ephemeral=true si le stockage est plein (document gardé en mémoire seulement). */
export async function addFile(file: File | Blob, name: string, ext: string, lastModified: number): Promise<{ meta: DocMeta; ephemeral: boolean; existing: boolean }> {
  const sig = `${name}|${file.size}|${lastModified}`;
  const docs = await listDocs();
  const dup = docs.find((d) => d.sig === sig);
  if (dup && (await getBlob(dup.id))) {
    const meta = { ...dup, openedAt: Date.now() };
    await putMeta(meta);
    return { meta, ephemeral: memBlobs.has(dup.id), existing: true };
  }
  const id = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const now = Date.now();
  const meta: DocMeta = { id, sig, name, ext, size: file.size, addedAt: now, openedAt: now, fav: false, pos: 0, bookmarks: [] };
  const db = await openDb();
  let ephemeral = false;
  if (db) {
    try {
      const tx = db.transaction(["docs", "blobs"], "readwrite");
      tx.objectStore("blobs").put(file, id);
      tx.objectStore("docs").put(meta);
      await txDone(tx);
    } catch {
      ephemeral = true;
    }
  } else ephemeral = true;
  if (ephemeral) {
    memBlobs.set(id, file);
    memMeta.set(id, meta);
  }
  return { meta, ephemeral, existing: false };
}

export async function removeDoc(id: string): Promise<void> {
  memBlobs.delete(id);
  memMeta.delete(id);
  const db = await openDb();
  if (!db) return;
  const tx = db.transaction(["docs", "blobs"], "readwrite");
  tx.objectStore("docs").delete(id);
  tx.objectStore("blobs").delete(id);
  await txDone(tx);
}

export async function restoreDoc(meta: DocMeta, blob: Blob): Promise<void> {
  const db = await openDb();
  if (!db) {
    memMeta.set(meta.id, meta);
    memBlobs.set(meta.id, blob);
    return;
  }
  const tx = db.transaction(["docs", "blobs"], "readwrite");
  tx.objectStore("blobs").put(blob, meta.id);
  tx.objectStore("docs").put(meta);
  await txDone(tx);
}

export async function clearAll(): Promise<void> {
  memBlobs.clear();
  memMeta.clear();
  const db = await openDb();
  if (!db) return;
  const tx = db.transaction(["docs", "blobs"], "readwrite");
  tx.objectStore("docs").clear();
  tx.objectStore("blobs").clear();
  await txDone(tx);
}

export async function storageUsage(): Promise<{ used: number; count: number }> {
  const docs = await listDocs();
  return { used: docs.reduce((a, d) => a + d.size, 0), count: docs.length };
}

export async function requestPersistence() {
  try {
    await navigator.storage?.persist?.();
  } catch {
    /* ignoré */
  }
}
