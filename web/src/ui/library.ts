import { FORMATS } from "../parsers";
import { formatRelative, formatSize, t } from "../i18n";
import { getBlob, getSettings, listDocs, patchMeta, removeDoc, restoreDoc, setSettings, type DocMeta, type Settings } from "../store";
import { isAndroid } from "../host";
import type { AppApi } from "../app";
import { showDetails } from "../reader/screen";
import { debounce, h, icon, iconButton } from "./dom";
import { confirmDialog, openMenu, promptDialog, toast } from "./sheet";
import { openSettings } from "./settings";

const KIND_LABEL = () => ({ pdf: t("kindPdf"), word: t("kindWord"), excel: t("kindExcel"), ppt: t("kindPpt"), text: t("kindText") });

export function badge(ext: string): HTMLElement {
  const kind = FORMATS[ext]?.kind ?? "text";
  return h("span", { class: `badge k-${kind}`, "aria-hidden": "true" }, ext.slice(0, 4).toUpperCase());
}

export function mountLibrary(container: HTMLElement, app: AppApi): { destroy(): void } {
  let docs: DocMeta[] = [];
  let query = "";
  const root = h("div", { class: "library" });
  container.replaceChildren(root);

  const header = h(
    "header",
    { class: "lib-head" },
    h("div", { class: "brand" }, h("div", { class: "logo", "aria-hidden": "true" }, "D"), h("div", null, h("h1", { text: t("appName") }), h("p", { class: "tag", text: t("tagline") }))),
    iconButton("settings", t("settings"), () => openSettings(() => app.refreshLibrary?.())),
  );
  const search = h("input", { type: "search", class: "field", placeholder: t("searchDocs"), "aria-label": t("searchDocs"), autocomplete: "off", enterkeyhint: "search" });
  const searchWrap = h("div", { class: "search-wrap" }, icon("search", 18), search);
  const chips = h("div", { class: "chips scroll-x", role: "group" });
  const sortBtn = h("button", { type: "button", class: "btn ghost small sort-btn", onclick: () => openSortMenu() });
  const hero = h("div", { class: "hero-slot" });
  const list = h("div", { class: "doc-list", role: "list" });
  const empty = h("div", { class: "empty", hidden: true });
  root.append(header, hero, searchWrap, h("div", { class: "filters" }, chips, sortBtn), list, empty);

  const fabs = h("div", { class: "fabs" });
  if (isAndroid || "webkitdirectory" in HTMLInputElement.prototype)
    fabs.append(h("button", { type: "button", class: "fab secondary", "aria-label": t("openFolder"), onclick: () => app.pickFolder() }, icon("folder", 22), h("span", { text: t("folder") })));
  fabs.append(h("button", { type: "button", class: "fab", "aria-label": t("openFiles"), onclick: () => app.pickFiles() }, icon("plus", 22), h("span", { text: t("open") })));
  root.append(fabs);

  function openSortMenu() {
    const s = getSettings();
    const opts: [Settings["sort"], string][] = [["recent", t("sortRecent")], ["name", t("sortName")], ["size", t("sortSize")], ["added", t("sortAdded")]];
    openMenu(undefined, opts.map(([v, label]) => ({ label, checked: s.sort === v, onSelect: () => { setSettings({ sort: v }); render(); } })));
  }

  function renderChips() {
    const f = getSettings().filter;
    const K = KIND_LABEL();
    const items: [Settings["filter"], string][] = [["all", t("all")], ["fav", `★ ${t("favorites")}`], ["pdf", K.pdf], ["word", K.word], ["excel", K.excel], ["ppt", K.ppt], ["text", K.text]];
    chips.replaceChildren(...items.map(([v, label]) => h("button", { type: "button", class: `chip ${f === v ? "on" : ""}`, "aria-pressed": String(f === v), onclick: () => { setSettings({ filter: v }); render(); }, text: label })));
    const sortLabel = { recent: t("sortRecent"), name: t("sortName"), size: t("sortSize"), added: t("sortAdded") }[getSettings().sort];
    sortBtn.textContent = `↕ ${sortLabel}`;
  }

  function visible(): DocMeta[] {
    const { filter, sort } = getSettings();
    const q = query.trim().toLowerCase();
    let out = docs.filter((d) => {
      if (q && !d.name.toLowerCase().includes(q)) return false;
      if (filter === "all") return true;
      if (filter === "fav") return d.fav;
      return FORMATS[d.ext]?.kind === filter;
    });
    out = [...out].sort((a, b) => {
      if (sort === "name") return a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });
      if (sort === "size") return b.size - a.size;
      if (sort === "added") return b.addedAt - a.addedAt;
      return b.openedAt - a.openedAt;
    });
    return out;
  }

  function itemMenu(d: DocMeta) {
    openMenu(d.name, [
      { label: d.fav ? t("unfavorite") : t("favorite"), icon: "star", onSelect: async () => { await patchMeta(d.id, { fav: !d.fav }); await reload(); } },
      { label: t("rename"), icon: "pencil", onSelect: async () => {
        const name = await promptDialog({ title: t("renameTitle"), value: d.name, confirm: t("rename") });
        if (name && name !== d.name) { await patchMeta(d.id, { name }); await reload(); }
      } },
      { label: t("details"), icon: "info", onSelect: () => showDetails(d) },
      { label: t("delete"), icon: "trash", danger: true, onSelect: async () => {
        if (!(await confirmDialog({ title: t("deleteTitle"), text: t("deleteText", { name: d.name }), confirm: t("delete"), danger: true }))) return;
        const blob = await getBlob(d.id);
        await removeDoc(d.id);
        await reload();
        toast(t("deleted"), blob ? { label: t("undo"), run: async () => { await restoreDoc(d, blob); await reload(); } } : undefined, 6000);
      } },
    ]);
  }

  function row(d: DocMeta): HTMLElement {
    const pct = Math.round(d.pos * 100);
    const meta = [FORMATS[d.ext]?.kind === "pdf" && d.pages ? `${d.pages} p.` : null, formatSize(d.size), formatRelative(d.openedAt)].filter(Boolean).join(" · ");
    return h(
      "div",
      { class: "doc-row", role: "listitem" },
      h(
        "button",
        { type: "button", class: "doc-main", onclick: () => app.nav.go(`#/doc/${d.id}`) },
        badge(d.ext),
        h("span", { class: "doc-text" }, h("span", { class: "doc-name", text: d.name }), h("span", { class: "doc-meta", text: meta }), pct > 0 ? h("span", { class: "bar", role: "progressbar", "aria-valuenow": String(pct), "aria-valuemin": "0", "aria-valuemax": "100" }, h("i", { style: `width:${pct}%` })) : null),
      ),
      h("button", { type: "button", class: `ib star ${d.fav ? "on" : ""}`, "aria-label": d.fav ? t("unfavorite") : t("favorite"), "aria-pressed": String(d.fav), onclick: async () => { await patchMeta(d.id, { fav: !d.fav }); await reload(); } }, icon("star", 20, d.fav)),
      iconButton("more", t("more"), () => itemMenu(d), { size: 20 }),
    );
  }

  function render() {
    renderChips();
    const items = visible();
    list.replaceChildren(...items.map(row));
    // reprise de lecture
    const last = [...docs].filter((d) => d.pos > 0.01 && d.pos < 0.99).sort((a, b) => b.openedAt - a.openedAt)[0];
    hero.replaceChildren();
    if (last && !query) {
      const pct = Math.round(last.pos * 100);
      hero.append(
        h(
          "button",
          { type: "button", class: "hero", onclick: () => app.nav.go(`#/doc/${last.id}`) },
          badge(last.ext),
          h("span", { class: "doc-text" }, h("span", { class: "hero-k", text: t("continueReading") }), h("span", { class: "doc-name", text: last.name }), h("span", { class: "bar" }, h("i", { style: `width:${pct}%` }))),
          h("span", { class: "hero-pct", text: `${pct} %` }),
        ),
      );
    }
    searchWrap.hidden = docs.length === 0;
    root.querySelector(".filters")!.toggleAttribute("hidden", docs.length === 0);
    empty.hidden = items.length > 0;
    list.hidden = items.length === 0;
    if (!items.length) {
      empty.replaceChildren();
      if (docs.length === 0) {
        empty.append(
          h("div", { class: "empty-art", "aria-hidden": "true" }, h("span", { class: "art s1" }), h("span", { class: "art s2" }), h("span", { class: "art s3" })),
          h("h2", { text: t("emptyTitle") }),
          h("p", { text: t("emptyText") }),
          h("div", { class: "privacy" }, icon("shield", 22), h("p", { text: t("privacyText") })),
        );
      } else empty.append(h("p", { class: "empty-note", text: t("noMatch") }));
    }
  }

  async function reload() {
    docs = await listDocs();
    render();
  }
  app.refreshLibrary = () => void reload().then(() => { /* langue changée */ location.reload(); });
  const onSearch = debounce(() => {
    query = search.value;
    render();
  }, 120);
  search.addEventListener("input", () => onSearch());
  void reload();
  const onVis = () => !document.hidden && void reload();
  document.addEventListener("visibilitychange", onVis);
  return {
    destroy() {
      document.removeEventListener("visibilitychange", onVis);
      app.refreshLibrary = undefined;
    },
  };
}
