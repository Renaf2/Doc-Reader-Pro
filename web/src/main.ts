import "./styles.css";
import { initTheme } from "./theme";
import { requestPersistence } from "./store";
import { ACCEPT, ingestFiles, type AppApi } from "./app";
import { fetchAsFile, isAndroid, onIncoming, pickFolderNative, type FolderEntry } from "./host";
import { isSupported } from "./parsers";
import { closeTopSheet, toast } from "./ui/sheet";
import { t } from "./i18n";
import { h } from "./ui/dom";

initTheme();
void requestPersistence();

const app = document.getElementById("app")!;
let depth = 0;
let current: { destroy(): void; back?: () => boolean } | null = null;
let routeSeq = 0;

const nav: AppApi["nav"] = {
  go(hash) {
    depth++;
    location.hash = hash;
  },
  replace(hash) {
    history.replaceState(null, "", hash);
    void route();
  },
  back(fallback = "#/") {
    if (depth > 0) {
      depth--;
      history.back();
    } else nav.replace(fallback);
  },
};

// sélecteur de fichiers caché
const picker = h("input", { type: "file", multiple: true, accept: ACCEPT, hidden: true, tabindex: "-1", "aria-hidden": "true" });
const dirPicker = h("input", { type: "file", hidden: true, tabindex: "-1", "aria-hidden": "true", webkitdirectory: "", directory: "" });
document.body.append(picker, dirPicker);
picker.addEventListener("change", () => {
  const files = [...(picker.files ?? [])];
  picker.value = "";
  void api.openFiles(files);
});
dirPicker.addEventListener("change", () => {
  const files = [...(dirPicker.files ?? [])].filter((f) => isSupported(f.name));
  dirPicker.value = "";
  void showFolder(
    files.map((f) => {
      const rel = (f as File & { webkitRelativePath: string }).webkitRelativePath || f.name;
      const parts = rel.split("/");
      return { path: parts.slice(1).join("/") || f.name, name: f.name, size: f.size, mtime: f.lastModified, file: f };
    }),
    files[0] ? ((files[0] as File & { webkitRelativePath: string }).webkitRelativePath.split("/")[0] ?? "") : "",
  );
});

async function showFolder(entries: FolderEntry[], title: string) {
  const { folderState } = await import("./ui/folder");
  folderState.entries = entries;
  folderState.cwd = "";
  folderState.title = title;
  nav.go("#/folder");
}

const api: AppApi = {
  nav,
  pickFiles: () => picker.click(),
  async pickFolder() {
    if (isAndroid) {
      const entries = await pickFolderNative();
      if (entries) await showFolder(entries, "");
    } else dirPicker.click();
  },
  async openFiles(files) {
    if (!files.length) return;
    document.body.classList.add("busy");
    try {
      const metas = await ingestFiles(files);
      if (metas.length === 1) nav.go(`#/doc/${metas[0].id}`);
      else if (metas.length > 1) {
        toast(`${metas.length} ✓`);
        if (location.hash && location.hash !== "#/" && location.hash !== "") nav.go("#/");
        else await route();
      }
    } finally {
      document.body.classList.remove("busy");
    }
  },
};

async function route() {
  const seq = ++routeSeq;
  try {
    current?.destroy();
  } catch (e) {
    console.warn(e);
  }
  current = null;
  const hash = location.hash.replace(/^#/, "") || "/";
  const doc = /^\/doc\/(.+)$/.exec(hash);
  document.body.dataset.screen = doc ? "reader" : hash.startsWith("/folder") ? "folder" : "library";
  if (doc) {
    const { mountReader } = await import("./reader/screen");
    const handle = await mountReader(app, decodeURIComponent(doc[1]), api);
    if (seq !== routeSeq) handle.destroy();
    else current = handle;
  } else if (hash.startsWith("/folder")) {
    const { folderState } = await import("./ui/folder");
    if (!folderState.entries.length) return nav.replace("#/");
    const { mountFolder } = await import("./ui/folder");
    current = mountFolder(app, api);
  } else {
    const { mountLibrary } = await import("./ui/library");
    current = mountLibrary(app, api);
  }
  if (!doc) window.scrollTo(0, 0);
}

window.addEventListener("hashchange", () => void route());

// Bouton retour Android
window.__onBack = () => {
  if (closeTopSheet()) return true;
  if (current?.back?.()) return true;
  if (location.hash && location.hash !== "#/" && location.hash !== "#") {
    nav.back("#/");
    return true;
  }
  return false;
};

// Glisser-déposer (bureau)
let dragDepth = 0;
const dropHint = h("div", { class: "drop-hint", hidden: true }, h("div", null, t("dropHere")));
document.body.append(dropHint);
window.addEventListener("dragenter", (e) => {
  if (!e.dataTransfer?.types.includes("Files")) return;
  dragDepth++;
  dropHint.hidden = false;
});
window.addEventListener("dragleave", () => {
  if (--dragDepth <= 0) {
    dragDepth = 0;
    dropHint.hidden = true;
  }
});
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", async (e) => {
  e.preventDefault();
  dragDepth = 0;
  dropHint.hidden = true;
  const items = [...(e.dataTransfer?.items ?? [])];
  const files: File[] = [];
  const walk = async (entry: FileSystemEntry): Promise<void> => {
    if (entry.isFile) files.push(await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej)));
    else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
        if (!batch.length) break;
        for (const c of batch) await walk(c);
      }
    }
  };
  const entries = items.map((i) => i.webkitGetAsEntry?.()).filter((x): x is FileSystemEntry => !!x);
  if (entries.length) for (const en of entries) await walk(en);
  else files.push(...(e.dataTransfer?.files ?? []));
  await api.openFiles(files);
});

// Fichiers reçus d'une autre application (Android : « Ouvrir avec »)
onIncoming(async (f) => {
  try {
    const file = await fetchAsFile(f.url, f.name, f.mtime);
    await api.openFiles([file]);
  } catch (e) {
    toast(e instanceof Error ? e.message : t("readError"));
  }
});

// Version web installable (service worker) — jamais dans la coque Android
if (!isAndroid && "serviceWorker" in navigator && location.protocol.startsWith("http") && location.hostname !== "localhost") {
  navigator.serviceWorker.register("./sw.js").catch(() => undefined);
}

void route();
