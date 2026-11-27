import { FORMATS } from "../parsers";
import { formatSize, formatRelative, t } from "../i18n";
import { stageToFile, type FolderEntry } from "../host";
import { ingestFiles, type AppApi } from "../app";
import { debounce, h, icon, iconButton } from "./dom";
import { toast } from "./sheet";
import { extOf } from "../parsers";
import { badge } from "./library";

export const folderState: { entries: FolderEntry[]; cwd: string; title: string } = { entries: [], cwd: "", title: "" };

const parent = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

export function mountFolder(container: HTMLElement, app: AppApi): { destroy(): void; back(): boolean } {
  const root = h("div", { class: "folder" });
  container.replaceChildren(root);
  let query = "";
  let byDate = false;
  let busy = false;
  const title = h("div", { class: "fol-title" });
  const up = iconButton("back", t("back"), () => goUp());
  const head = h("header", { class: "lib-head small" }, up, title);
  const filter = h("input", { type: "search", class: "field", placeholder: t("filterFiles"), "aria-label": t("filterFiles") });
  const sortBtn = h("button", { type: "button", class: "btn ghost small", onclick: () => { byDate = !byDate; render(); } });
  const list = h("div", { class: "doc-list", role: "list" });
  root.append(head, h("div", { class: "search-wrap" }, icon("search", 18), filter), h("div", { class: "filters" }, h("span", { class: "muted small grow", id: "fol-count" }), sortBtn), list);

  function goUp() {
    if (folderState.cwd) {
      folderState.cwd = parent(folderState.cwd);
      query = "";
      filter.value = "";
      render();
    } else app.nav.back("#/");
  }

  function children() {
    const cwd = folderState.cwd;
    const prefix = cwd ? `${cwd}/` : "";
    const dirs = new Map<string, number>();
    const files: FolderEntry[] = [];
    for (const e of folderState.entries) {
      if (!e.path.startsWith(prefix)) continue;
      const rest = e.path.slice(prefix.length);
      const slash = rest.indexOf("/");
      if (slash >= 0) {
        const d = rest.slice(0, slash);
        dirs.set(d, (dirs.get(d) ?? 0) + 1);
      } else files.push(e);
    }
    const q = query.trim().toLowerCase();
    const dl = [...dirs.entries()].filter(([n]) => !q || n.toLowerCase().includes(q)).sort((a, b) => a[0].localeCompare(b[0], undefined, { sensitivity: "base", numeric: true }));
    const fl = files.filter((f) => !q || f.name.toLowerCase().includes(q)).sort((a, b) => (byDate ? b.mtime - a.mtime : a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true })));
    return { dl, fl };
  }

  function render() {
    title.replaceChildren(h("div", { class: "t1", text: folderState.cwd ? folderState.cwd.split("/").pop()! : folderState.title || t("folder") }), h("div", { class: "t2", text: folderState.cwd || t("appName") }));
    const { dl, fl } = children();
    sortBtn.textContent = byDate ? `↕ ${t("sortRecent")}` : `↕ ${t("sortName")}`;
    root.querySelector("#fol-count")!.textContent = t("items", { n: dl.length + fl.length });
    list.replaceChildren(
      ...dl.map(([name, n]) =>
        h("div", { class: "doc-row", role: "listitem" }, h("button", { type: "button", class: "doc-main", onclick: () => { folderState.cwd = folderState.cwd ? `${folderState.cwd}/${name}` : name; query = ""; filter.value = ""; render(); } }, h("span", { class: "badge k-dir" }, icon("folder", 20)), h("span", { class: "doc-text" }, h("span", { class: "doc-name", text: name }), h("span", { class: "doc-meta", text: t("items", { n }) })), icon("right", 18))),
      ),
      ...fl.map((f) =>
        h("div", { class: "doc-row", role: "listitem" }, h("button", { type: "button", class: "doc-main", disabled: busy, onclick: () => void open(f) }, badge(extOf(f.name)), h("span", { class: "doc-text" }, h("span", { class: "doc-name", text: f.name }), h("span", { class: "doc-meta", text: `${formatSize(f.size)}${f.mtime ? ` · ${formatRelative(f.mtime)}` : ""}` })))),
      ),
    );
    if (!dl.length && !fl.length) list.append(h("p", { class: "empty-note", text: folderState.entries.length ? t("noMatch") : t("folderEmpty") }));
  }

  async function open(f: FolderEntry) {
    if (busy) return;
    busy = true;
    document.body.classList.add("busy");
    try {
      const file = await stageToFile(f);
      const [meta] = await ingestFiles([file]);
      if (meta) app.nav.go(`#/doc/${meta.id}`);
    } catch (e) {
      toast(e instanceof Error ? e.message : t("readError"));
    } finally {
      busy = false;
      document.body.classList.remove("busy");
    }
  }

  filter.addEventListener("input", debounce(() => { query = filter.value; render(); }, 120));
  render();
  void FORMATS;
  return { destroy() {}, back: () => (folderState.cwd ? (goUp(), true) : false) };
}
