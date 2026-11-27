// Passerelle avec la coque Android (WebView). Sans elle (navigateur / PWA), tout fonctionne sans.
type AndroidHostApi = {
  pickFolder(): void;
  stage(uri: string, id: string): void;
  openExternal(url: string): void;
  keepScreenOn(on: boolean): void;
  setBars(color: string, dark: boolean): void;
  takePending(): string;
  version(): string;
};

declare global {
  interface Window {
    AndroidHost?: AndroidHostApi;
    __host?: HostCallbacks;
    __onBack?: () => boolean;
  }
}

export type FolderEntry = { path: string; name: string; size: number; mtime: number; uri?: string; file?: File };
type Incoming = { url: string; name: string; mtime?: number };

type HostCallbacks = {
  incoming(json: string): void;
  folder(json: string): void;
  staged(id: string, url: string, name: string): void;
  stageFailed(id: string, message: string): void;
};

const A = window.AndroidHost;
export const isAndroid = !!A;
export const appVersion = (() => {
  try {
    return A?.version() ?? "1.0.0";
  } catch {
    return "1.0.0";
  }
})();

let incomingHandler: ((f: Incoming) => void) | null = null;
const queued: Incoming[] = [];
let folderResolve: ((e: FolderEntry[] | null) => void) | null = null;
const staging = new Map<string, { ok: (u: { url: string; name: string }) => void; fail: (m: string) => void }>();

window.__host = {
  incoming(json) {
    try {
      const f = JSON.parse(json) as Incoming;
      if (incomingHandler) incomingHandler(f);
      else queued.push(f);
    } catch {
      /* ignoré */
    }
  },
  folder(json) {
    try {
      folderResolve?.(json ? (JSON.parse(json) as FolderEntry[]) : null);
    } catch {
      folderResolve?.(null);
    }
    folderResolve = null;
  },
  staged(id, url, name) {
    staging.get(id)?.ok({ url, name });
    staging.delete(id);
  },
  stageFailed(id, message) {
    staging.get(id)?.fail(message);
    staging.delete(id);
  },
};

export function onIncoming(handler: (f: Incoming) => void) {
  incomingHandler = handler;
  try {
    const pending = A?.takePending();
    if (pending) window.__host?.incoming(pending);
  } catch {
    /* ignoré */
  }
  while (queued.length) handler(queued.shift()!);
}

export function pickFolderNative(): Promise<FolderEntry[] | null> {
  return new Promise((resolve) => {
    folderResolve = resolve;
    A?.pickFolder();
  });
}

export async function stageToFile(entry: FolderEntry): Promise<File> {
  if (entry.file) return entry.file;
  if (!entry.uri || !A) throw new Error("Fichier introuvable");
  const id = crypto.randomUUID ? crypto.randomUUID() : String(Math.random());
  const res = await new Promise<{ url: string; name: string }>((ok, fail) => {
    staging.set(id, { ok, fail: (m) => fail(new Error(m)) });
    A.stage(entry.uri!, id);
  });
  return fetchAsFile(res.url, entry.name, entry.mtime);
}

export async function fetchAsFile(url: string, name: string, mtime?: number): Promise<File> {
  const r = await fetch(url);
  if (!r.ok) throw new Error("Lecture du fichier impossible");
  const blob = await r.blob();
  return new File([blob], name, { lastModified: mtime ?? Date.now() });
}

export function openExternal(url: string): boolean {
  if (!/^(https?:|mailto:|tel:)/i.test(url)) return false;
  if (A) {
    A.openExternal(url);
    return true;
  }
  window.open(url, "_blank", "noopener,noreferrer");
  return true;
}

export function keepScreenOn(on: boolean) {
  try {
    A?.keepScreenOn(on);
  } catch {
    /* ignoré */
  }
  // navigateur : Wake Lock
  try {
    if (!A && "wakeLock" in navigator) {
      if (on) void (navigator as unknown as { wakeLock: { request(t: string): Promise<{ release(): void }> } }).wakeLock.request("screen").then((l) => (wl = l)).catch(() => undefined);
      else {
        wl?.release();
        wl = null;
      }
    }
  } catch {
    /* ignoré */
  }
}
let wl: { release(): void } | null = null;

export function setSystemBars(color: string, dark: boolean) {
  try {
    A?.setBars(color, dark);
  } catch {
    /* ignoré */
  }
}
