import { getBlob, getMeta, getSettings, patchMeta, type Bookmark, type DocMeta } from "../store";
import { FORMATS, parseDocument } from "../parsers";
import type { Parsed } from "../parsers/types";
import { t, formatSize, formatDate } from "../i18n";
import { debounce, h, icon, iconButton } from "../ui/dom";
import { confirmDialog, openMenu, openSheet, toast, hasSheet, closeTopSheet } from "../ui/sheet";
import { themeChips } from "../ui/settings";
import { keepScreenOn, openExternal } from "../host";
import type { AppApi } from "../app";
import type { ReaderView, TocItem, ViewContext } from "./types";

export type ReaderHandle = { destroy(): void; back(): boolean };

export function openLinkDialog(url: string, toastFn: (m: string) => void) {
  const ok = /^(https?:|mailto:|tel:)/i.test(url);
  if (!ok) return;
  const body = h(
    "div",
    { class: "dialog" },
    h("p", { class: "dialog-text", text: t("externalText") }),
    h("p", { class: "link-url selectable", text: url }),
    h(
      "div",
      { class: "dialog-actions" },
      h("button", { type: "button", class: "btn ghost", onclick: () => { void navigator.clipboard?.writeText(url).then(() => toastFn(t("copied")), () => undefined); handle.close(); }, text: t("copyLink") }),
      h("button", { type: "button", class: "btn primary", onclick: () => { openExternal(url); handle.close(); }, text: t("openLink") }),
    ),
  );
  const handle = openSheet({ title: t("externalLink"), body });
}

export function showDetails(meta: DocMeta) {
  const kv = (k: string, v: string) => h("div", { class: "kv" }, h("span", { class: "k", text: k }), h("span", { class: "v", text: v }));
  openSheet({
    title: t("details"),
    body: h(
      "div",
      { class: "details" },
      h("div", { class: "kv col" }, h("span", { class: "k", text: meta.name.length ? "Nom" : "" }), h("span", { class: "v selectable", text: meta.name })),
      kv(t("type"), meta.ext.toUpperCase()),
      kv(t("size"), formatSize(meta.size)),
      meta.pages ? kv(t("pages"), String(meta.pages)) : null,
      kv(t("added"), formatDate(meta.addedAt)),
      kv(t("lastOpened"), formatDate(meta.openedAt)),
      kv(t("progress"), `${Math.round(meta.pos * 100)} %`),
    ),
  });
}

export async function mountReader(container: HTMLElement, id: string, app: AppApi): Promise<ReaderHandle> {
  let destroyed = false;
  let view: ReaderView | null = null;
  const meta0 = await getMeta(id);
  const reader = h("div", { class: "reader loading" });
  container.replaceChildren(reader);

  const title = h("div", { class: "rtitle" });
  const topBar = h("header", { class: "rbar top" });
  const back = iconButton("back", t("back"), () => app.nav.back("#/"));
  topBar.append(back, title);
  reader.append(topBar);

  if (!meta0) {
    reader.classList.remove("loading");
    reader.append(h("div", { class: "reader-error" }, h("p", { text: t("notAvailable") }), h("button", { type: "button", class: "btn primary", onclick: () => app.nav.back("#/"), text: t("back") })));
    return { destroy() { destroyed = true; }, back: () => false };
  }
  let meta: DocMeta = meta0;
  title.append(h("div", { class: "t1", text: meta.name }), h("div", { class: "t2", text: `${meta.ext.toUpperCase()} · ${formatSize(meta.size)}` }));
  reader.append(h("div", { class: "reader-loading" }, h("div", { class: "spinner" }), h("p", { text: t("opening") })));

  let parsed: Parsed;
  try {
    const blob = await getBlob(id);
    if (!blob) throw new Error(t("notAvailable"));
    const buf = await blob.arrayBuffer();
    parsed = await parseDocument(buf, meta.ext);
  } catch (e) {
    if (destroyed) return { destroy() {}, back: () => false };
    reader.classList.remove("loading");
    reader.querySelector(".reader-loading")?.remove();
    reader.append(
      h("div", { class: "reader-error" }, h("p", { class: "err-title", text: t("readError") }), h("p", { class: "muted", text: e instanceof Error ? e.message : String(e) }), h("button", { type: "button", class: "btn primary", onclick: () => app.nav.back("#/"), text: t("back") })),
    );
    return { destroy() {}, back: () => false };
  }
  if (destroyed) {
    if (parsed.kind === "flow") parsed.dispose?.();
    return { destroy() {}, back: () => false };
  }

  const persist = debounce(() => {
    if (!view) return;
    void patchMeta(id, { ...view.state(), openedAt: Date.now() }).then((m) => m && (meta = m));
  }, 700);

  const ctx: ViewContext = {
    get meta() {
      return meta;
    },
    changed: () => {
      syncChrome();
      persist();
    },
    tap: () => toggleChrome(),
    link: (url) => openLinkDialog(url, toast),
    toast,
  } as ViewContext;

  const kind = FORMATS[meta.ext]?.kind;
  if (parsed.kind === "pdf") view = await (await import("./pdf")).createPdfView(parsed.data, ctx);
  else if (parsed.kind === "flow") view = (await import("./flow")).createFlowView(parsed, ctx);
  else view = (await import("./sheet")).createSheetView(parsed, ctx);
  const v = view;
  const bottomExtra = (v as { bottom?: HTMLElement }).bottom;

  reader.classList.remove("loading");
  reader.querySelector(".reader-loading")?.remove();
  reader.dataset.kind = parsed.kind;
  void patchMeta(id, { openedAt: Date.now() });

  // ---------- barre du haut ----------
  const markBtn = iconButton("bookmark", t("addBookmark"), () => toggleBookmark());
  const searchBtn = iconButton("search", t("searchInDoc"), () => openSearch());
  const moreBtn = iconButton("more", t("more"), () =>
    openMenu(meta.name, [
      { label: t("details"), icon: "info", onSelect: () => showDetails(meta) },
      { label: meta.fav ? t("unfavorite") : t("favorite"), icon: "star", onSelect: async () => { const m = await patchMeta(id, { fav: !meta.fav }); if (m) meta = m; } },
      { label: t("bookmarks"), icon: "bookmark", onSelect: () => openContents("marks") },
    ]),
  );
  topBar.append(searchBtn, markBtn, moreBtn);

  // ---------- recherche ----------
  const input = h("input", { type: "search", class: "field search-input", placeholder: t("searchInDoc"), "aria-label": t("searchInDoc"), enterkeyhint: "search", autocomplete: "off", spellcheck: "false" });
  const count = h("span", { class: "search-count", "aria-live": "polite" });
  const prev = iconButton("up", t("prev"), () => step(-1));
  const next = iconButton("down", t("next"), () => step(1));
  const closeSearchBtn = iconButton("x", t("close"), () => closeSearch());
  const searchBar = h("div", { class: "searchbar", hidden: true }, input, count, prev, next, closeSearchBtn);
  let searchOpen = false;
  let total = 0;
  let curIdx = 0;
  let searchSeq = 0;
  function openSearch() {
    searchOpen = true;
    searchBar.hidden = false;
    reader.classList.add("searching");
    showChrome();
    input.focus();
    input.select();
  }
  function closeSearch() {
    if (!searchOpen) return;
    searchOpen = false;
    searchBar.hidden = true;
    reader.classList.remove("searching");
    v.searchClear();
    input.value = "";
    count.textContent = "";
    total = 0;
  }
  async function doSearch() {
    const q = input.value;
    const seq = ++searchSeq;
    if (!q.trim()) {
      v.searchClear();
      count.textContent = "";
      total = 0;
      return;
    }
    count.textContent = "…";
    const n = await v.search(q);
    if (seq !== searchSeq) return;
    total = n;
    curIdx = n ? 1 : 0;
    count.textContent = n ? t("hit", { i: 1, n }) : t("noResult");
  }
  const debounced = debounce(() => void doSearch(), 300);
  input.addEventListener("input", () => debounced());
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (input.value.trim() && !total) void doSearch();
      else step(e.shiftKey ? -1 : 1);
    }
  });
  function step(dir: 1 | -1) {
    if (!total) return;
    curIdx = v.searchStep(dir);
    count.textContent = t("hit", { i: curIdx, n: total });
  }
  reader.append(searchBar);
  reader.append(v.el);

  // ---------- barre du bas ----------
  const label = h("span", { class: "scrub-label" });
  const slider = h("input", { type: "range", class: "range scrub", min: 0, max: 1000, step: 1, value: 0, "aria-label": t("goToPage") });
  let dragging = false;
  slider.addEventListener("input", () => {
    dragging = true;
    v.seekFrac(Number(slider.value) / 1000);
  });
  slider.addEventListener("change", () => (dragging = false));
  const tocBtn = iconButton("list", t("contents"), () => openContents("toc"));
  const aaBtn = iconButton("type", t("appearance"), () => openAppearance());
  const mid = bottomExtra ?? h("div", { class: "scrub-wrap" }, slider, label);
  const bottomBar = h("footer", { class: "rbar bottom" }, tocBtn, mid, aaBtn);
  const pill = h("div", { class: "pill", "aria-hidden": "true" });
  reader.append(pill, bottomBar);

  function syncChrome() {
    const lab = v.label();
    label.textContent = lab;
    pill.textContent = lab;
    if (!dragging) slider.value = String(Math.round(v.getPos() * 1000));
    const m = v.isMarked(meta.bookmarks);
    markBtn.classList.toggle("on", !!m);
    markBtn.replaceChildren(icon("bookmark", 22, !!m));
    markBtn.setAttribute("aria-label", m ? t("removeBookmark") : t("addBookmark"));
  }
  if (v.step() < 0.01) slider.step = String(Math.max(1, Math.round(v.step() * 1000)));

  // ---------- chrome ----------
  let chromeOn = true;
  function showChrome() {
    chromeOn = true;
    reader.classList.remove("chrome-off");
  }
  function hideChrome() {
    if (searchOpen || hasSheet()) return;
    chromeOn = false;
    reader.classList.add("chrome-off");
  }
  function toggleChrome() {
    if (searchOpen) {
      input.blur();
      return;
    }
    if (chromeOn) hideChrome();
    else showChrome();
  }
  const autoHide = window.setTimeout(() => hideChrome(), 3200);

  // ---------- signets ----------
  async function toggleBookmark() {
    const existing = v.isMarked(meta.bookmarks);
    let list: Bookmark[];
    if (existing) {
      list = meta.bookmarks.filter((b) => b.id !== existing.id);
      toast(t("bookmarkRemoved"));
    } else {
      const m = v.mark();
      list = [...meta.bookmarks, { id: crypto.randomUUID?.() ?? String(Date.now()), label: m.label, pos: m.pos, page: m.page, sheet: m.sheet, row: m.row, ts: Date.now() }];
      toast(t("bookmarkAdded"));
    }
    const m = await patchMeta(id, { bookmarks: list });
    if (m) meta = m;
    syncChrome();
  }

  async function openContents(tab: "toc" | "marks") {
    const list = h("div", { class: "list" });
    const tabs = h("div", { class: "seg" });
    const body = h("div", { class: "contents" }, tabs, list);
    const handle = openSheet({ title: undefined, body, tall: true });
    let tocItems: TocItem[] | null = null;
    async function show(which: "toc" | "marks") {
      tabs.replaceChildren(
        h("button", { type: "button", class: `seg-btn ${which === "toc" ? "on" : ""}`, onclick: () => void show("toc"), text: t("contents") }),
        h("button", { type: "button", class: `seg-btn ${which === "marks" ? "on" : ""}`, onclick: () => void show("marks"), text: `${t("bookmarks")}${meta.bookmarks.length ? ` (${meta.bookmarks.length})` : ""}` }),
      );
      list.replaceChildren();
      if (which === "toc") {
        list.append(h("div", { class: "spinner small" }));
        tocItems ??= await v.toc().catch(() => []);
        list.replaceChildren();
        if (!tocItems.length) list.append(h("p", { class: "empty-note", text: t("noContents") }));
        for (const it of tocItems)
          list.append(h("button", { type: "button", class: "row-btn", style: `padding-left:${16 + Math.min(it.level, 5) * 16}px`, onclick: () => { handle.close(); setTimeout(() => void it.go(), 80); } }, h("span", { class: "grow", text: it.title })));
      } else {
        if (!meta.bookmarks.length) list.append(h("p", { class: "empty-note", text: t("noBookmarks") }));
        for (const b of [...meta.bookmarks].sort((a, c) => a.pos - c.pos))
          list.append(
            h(
              "div",
              { class: "row-btn split" },
              h("button", { type: "button", class: "grow left", onclick: () => { handle.close(); setTimeout(() => v.goMark(b), 80); } }, h("span", { class: "bm-label", text: b.label }), h("span", { class: "muted small", text: b.page ? t("page", { n: b.page }) : `${Math.round(b.pos * 100)} %` })),
              iconButton("trash", t("delete"), async () => { const m = await patchMeta(id, { bookmarks: meta.bookmarks.filter((x) => x.id !== b.id) }); if (m) meta = m; syncChrome(); void show("marks"); }),
            ),
          );
      }
    }
    await show(tab);
  }

  function openAppearance() {
    const body = h("div", { class: "settings" }, h("div", { class: "setting-label", text: t("theme") }), themeChips(() => v.applySettings()));
    const extra = v.appearance();
    if (extra) body.append(extra);
    openSheet({ title: t("appearance"), body, tall: false });
  }

  // clavier
  const onKey = (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
      e.preventDefault();
      openSearch();
    } else if (e.key === "/" && !(e.target instanceof HTMLInputElement)) {
      e.preventDefault();
      openSearch();
    } else if (e.key === "Escape" && !hasSheet()) {
      if (searchOpen) closeSearch();
      else app.nav.back("#/");
    } else if (e.key === "F3" || ((e.key === "n" || e.key === "N") && !(e.target instanceof HTMLInputElement) && searchOpen)) {
      e.preventDefault();
      step(e.shiftKey ? -1 : 1);
    }
  };
  document.addEventListener("keydown", onKey);
  const onHide = () => persist.flush();
  document.addEventListener("visibilitychange", onHide);
  window.addEventListener("pagehide", onHide);

  const unsub = (await import("../store")).onSettings(() => v.applySettings());
  if (getSettings().keepAwake) keepScreenOn(true);
  syncChrome();
  void kind;

  return {
    back() {
      if (closeTopSheet()) return true;
      if (searchOpen) {
        closeSearch();
        return true;
      }
      return false;
    },
    destroy() {
      destroyed = true;
      clearTimeout(autoHide);
      persist.flush();
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onHide);
      unsub();
      keepScreenOn(false);
      v.destroy();
    },
  };
}
void confirmDialog;
