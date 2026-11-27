import { fold, h, icon } from "../ui/dom";
import { getSettings, setSettings, type Bookmark } from "../store";
import { t } from "../i18n";
import { colName } from "../parsers/util";
import type { Sheet, SheetsDoc } from "../parsers/types";
import { openSheet } from "../ui/sheet";
import type { MarkInfo, ReaderView, TocItem, ViewContext } from "./types";

const HEAD_H = 28;
const NUM_W = 46;
const BUF = 6;
const NUMERIC = /^[\s(+-]*[$€£]?\s*\d[\d\s .,]*\s*(%|[$€£]|E[+-]?\d+)?\s*\)?$/;

type Hit = { s: number; r: number; c: number };

export function createSheetView(doc: SheetsDoc, ctx: ViewContext): ReaderView & { bottom: HTMLElement } {
  const sheets = doc.sheets.some((s) => !s.hidden) ? doc.sheets.filter((s) => !s.hidden) : doc.sheets;
  let active = Math.min(Math.max(0, ctx.meta.sheet ?? 0), sheets.length - 1);
  let freeze = true;
  const widthCache = new Map<number, number[]>();

  const root = h("div", { class: "sheet-view" });
  const scroller = h("div", { class: "grid-scroll", tabindex: "0" });
  const grid = h("div", { class: "grid" });
  const head = h("div", { class: "g-head" });
  const frozenEl = h("div", { class: "g-frozen" });
  const rowsEl = h("div", { class: "g-rows" });
  grid.append(head, frozenEl, rowsEl);
  scroller.append(grid);
  root.append(scroller);
  const tabs = h("div", { class: "sheet-tabs", role: "tablist" });

  const scale = () => Math.max(0.7, Math.min(2, getSettings().fontSize / 110));
  const rowH = () => Math.round(34 * scale());
  const cur = () => sheets[active];

  function looksLikeHeader(sh: Sheet): boolean {
    const r0 = sh.rows[0];
    if (!r0 || sh.rows.length < 3) return false;
    const filled = r0.filter((x) => x && x.trim());
    return filled.length >= 2 && filled.every((x) => !NUMERIC.test(x));
  }

  function widths(si: number): number[] {
    const hit = widthCache.get(si);
    if (hit) return hit;
    const sh = sheets[si];
    const out: number[] = [];
    const sample = Math.min(sh.rows.length, 300);
    for (let c = 0; c < sh.cols; c++) {
      const declared = sh.widths?.[c];
      if (declared === 0) {
        out.push(0);
        continue;
      }
      let w: number;
      if (declared) w = declared * 7 + 14;
      else {
        let max = 0;
        for (let r = 0; r < sample; r++) {
          const v = sh.rows[r]?.[c];
          if (v) max = Math.max(max, Math.min(v.length, 42));
        }
        w = max * 8.3 + 26;
      }
      out.push(Math.round(Math.min(340, Math.max(declared ? 40 : 56, w))));
    }
    widthCache.set(si, out);
    return out;
  }

  let prefix: number[] = [];
  let totalW = 0;
  function computePrefix() {
    const w = widths(active).map((x) => Math.round(x * scale()));
    prefix = [0];
    for (const x of w) prefix.push(prefix[prefix.length - 1] + x);
    totalW = NUM_W + prefix[prefix.length - 1];
  }

  let hits: Hit[] = [];
  let hitSet = new Set<number>();
  let curHit = -1;
  const key = (r: number, c: number) => r * 16384 + c;
  let selected = -1;

  let lastRange = "";
  function render(force = false) {
    const sh = cur();
    const rh = rowH();
    const nRows = sh.rows.length;
    const hasFrozen = freeze && nRows > 1;
    const headOff = HEAD_H + (hasFrozen ? rh : 0);
    const firstData = hasFrozen ? 1 : 0;
    const top = scroller.scrollTop;
    const first = Math.max(firstData, Math.floor((top - headOff) / rh) + firstData - BUF);
    const last = Math.min(nRows - 1, Math.ceil((top + scroller.clientHeight - headOff) / rh) + firstData + BUF);
    const left = scroller.scrollLeft;
    const viewW = scroller.clientWidth;
    // colonnes visibles
    let c0 = 0;
    while (c0 < sh.cols && NUM_W + prefix[c0 + 1] < left) c0++;
    c0 = Math.max(0, c0 - 1);
    let c1 = c0;
    while (c1 < sh.cols - 1 && NUM_W + prefix[c1] < left + viewW) c1++;
    c1 = Math.min(sh.cols - 1, c1 + 1);
    const range = `${active}|${first}|${last}|${c0}|${c1}|${hasFrozen}|${scale()}`;
    if (!force && range === lastRange) return;
    lastRange = range;
    const fs = `${Math.round(14 * scale() * 10) / 10}px`;
    grid.style.setProperty("--rh", `${rh}px`);
    grid.style.setProperty("--fs", fs);
    grid.style.width = `${totalW}px`;
    rowsEl.style.height = `${Math.max(0, (nRows - firstData) * rh)}px`;

    const mkCell = (r: number, c: number) => {
      const v = sh.rows[r]?.[c] ?? "";
      const k = key(r, c);
      const cell = h("div", { class: `cell${v && NUMERIC.test(v) ? " num" : ""}${hitSet.has(k) ? " hit" : ""}${hits[curHit] && hits[curHit].s === active && hits[curHit].r === r && hits[curHit].c === c ? " cur" : ""}${selected === k ? " sel" : ""}`, "data-r": String(r), "data-c": String(c), style: `left:${NUM_W + prefix[c]}px;width:${prefix[c + 1] - prefix[c]}px` });
      cell.textContent = v;
      return cell;
    };
    const mkRow = (r: number, topPx: number | null) => {
      const row = h("div", { class: "g-row", style: topPx == null ? `width:${totalW}px` : `top:${topPx}px;width:${totalW}px` }, h("div", { class: "g-num", text: String(r + 1) }));
      for (let c = c0; c <= c1; c++) if (prefix[c + 1] - prefix[c] > 0) row.append(mkCell(r, c));
      return row;
    };

    // en-tête colonnes
    head.replaceChildren(h("div", { class: "g-corner" }));
    head.style.width = `${totalW}px`;
    for (let c = c0; c <= c1; c++) {
      const w = prefix[c + 1] - prefix[c];
      if (w > 0) head.append(h("div", { class: "g-col", style: `left:${NUM_W + prefix[c]}px;width:${w}px`, text: colName(c) }));
    }
    frozenEl.replaceChildren();
    frozenEl.style.width = `${totalW}px`;
    frozenEl.style.display = hasFrozen ? "block" : "none";
    if (hasFrozen) frozenEl.append(mkRow(0, null));
    const frag = document.createDocumentFragment();
    for (let r = first; r <= last; r++) frag.append(mkRow(r, (r - firstData) * rh));
    rowsEl.replaceChildren(frag);
  }

  function topRow(): number {
    const rh = rowH();
    const hasFrozen = freeze && cur().rows.length > 1;
    return Math.max(0, Math.min(cur().rows.length - 1, Math.floor(scroller.scrollTop / rh) + (hasFrozen ? 1 : 0)));
  }

  let raf = 0;
  scroller.addEventListener(
    "scroll",
    () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        render();
        ctx.changed();
      });
    },
    { passive: true },
  );

  function setSheet(i: number, resetScroll = true) {
    active = Math.min(Math.max(0, i), sheets.length - 1);
    freeze = looksLikeHeader(cur());
    computePrefix();
    lastRange = "";
    if (resetScroll) {
      scroller.scrollTop = 0;
      scroller.scrollLeft = 0;
    }
    render(true);
    renderTabs();
    ctx.changed();
  }

  function renderTabs() {
    tabs.replaceChildren(
      ...sheets.map((s, i) => h("button", { type: "button", role: "tab", class: `tab ${i === active ? "on" : ""}`, "aria-selected": String(i === active), onclick: () => setSheet(i), text: s.name })),
    );
    tabs.querySelector(".tab.on")?.scrollIntoView({ inline: "center", block: "nearest" });
  }

  function showCell(r: number, c: number) {
    const sh = cur();
    const v = sh.rows[r]?.[c] ?? "";
    const f = sh.formulas?.get(r * 16384 + c);
    const body = h(
      "div",
      { class: "cell-detail" },
      h("div", { class: "kv" }, h("span", { class: "k", text: t("cell") }), h("span", { class: "v", text: `${colName(c)}${r + 1}` })),
      h("div", { class: "kv col" }, h("span", { class: "k", text: t("value") }), h("div", { class: "v selectable", text: v || "—" })),
      f ? h("div", { class: "kv col" }, h("span", { class: "k", text: t("formula") }), h("code", { class: "v selectable", text: f })) : null,
      h("div", { class: "dialog-actions" }, h("button", { type: "button", class: "btn primary", onclick: () => { void navigator.clipboard?.writeText(v).then(() => ctx.toast(t("copied")), () => undefined); }, text: t("copy") })),
    );
    selected = key(r, c);
    render(true);
    openSheet({ title: `${sh.name} · ${colName(c)}${r + 1}`, body, onClose: () => { selected = -1; render(true); } });
  }

  rowsEl.addEventListener("click", (e) => onGridClick(e));
  frozenEl.addEventListener("click", (e) => onGridClick(e));
  function onGridClick(e: MouseEvent) {
    const cell = (e.target as HTMLElement).closest<HTMLElement>(".cell");
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    if (!cell) return;
    showCell(Number(cell.dataset.r), Number(cell.dataset.c));
  }
  head.addEventListener("click", () => ctx.tap());
  root.addEventListener("click", (e) => {
    if (e.target === root || e.target === scroller) ctx.tap();
  });

  function scrollToCell(r: number, c: number) {
    const rh = rowH();
    const hasFrozen = freeze && cur().rows.length > 1;
    const y = (r - (hasFrozen ? 1 : 0)) * rh;
    scroller.scrollTop = Math.max(0, y - scroller.clientHeight / 3);
    const x = NUM_W + prefix[c];
    scroller.scrollLeft = Math.max(0, x - scroller.clientWidth / 3);
    render(true);
  }

  const ro = new ResizeObserver(() => render(true));
  ro.observe(scroller);

  const view: ReaderView & { bottom: HTMLElement } = {
    el: root,
    bottom: tabs,
    getPos() {
      const n = cur().rows.length;
      return n > 1 ? topRow() / (n - 1) : 0;
    },
    seekFrac(f) {
      const n = cur().rows.length;
      const hasFrozen = freeze && n > 1;
      scroller.scrollTop = Math.max(0, (Math.round(f * (n - 1)) - (hasFrozen ? 1 : 0)) * rowH());
    },
    label: () => `${cur().name} · ${t("sheetRow", { n: topRow() + 1 })}`,
    step: () => 1 / Math.max(1, cur().rows.length - 1),
    mark(): MarkInfo {
      return { pos: view.getPos(), sheet: active, row: topRow(), label: `${cur().name} · ${t("sheetRow", { n: topRow() + 1 })}` };
    },
    goMark(b: Bookmark) {
      if (b.sheet != null && b.sheet !== active) setSheet(b.sheet, true);
      const row = b.row ?? 0;
      const hasFrozen = freeze && cur().rows.length > 1;
      scroller.scrollTop = Math.max(0, (row - (hasFrozen ? 1 : 0)) * rowH());
    },
    isMarked: (list) => list.find((b) => b.sheet === active && Math.abs((b.row ?? 0) - topRow()) < 12),
    async toc(): Promise<TocItem[]> {
      return sheets.map((s, i) => ({ title: `${s.name}  ·  ${t("rowsCols", { r: s.rows.length, c: s.cols })}`, level: 0, go: () => setSheet(i) }));
    },
    async search(q) {
      const needle = fold(q.trim());
      hits = [];
      hitSet = new Set();
      curHit = -1;
      if (needle) {
        outer: for (let s = 0; s < sheets.length; s++) {
          const rows = sheets[s].rows;
          for (let r = 0; r < rows.length; r++) {
            const row = rows[r];
            for (let c = 0; c < row.length; c++) {
              const v = row[c];
              if (v && fold(v).includes(needle)) {
                hits.push({ s, r, c });
                if (hits.length >= 5000) break outer;
              }
            }
          }
        }
      }
      rebuildHitSet();
      if (hits.length) {
        const i = hits.findIndex((x) => x.s === active && x.r >= topRow());
        curHit = i < 0 ? 0 : i;
        goHit();
      } else render(true);
      return hits.length;
    },
    searchStep(dir) {
      if (!hits.length) return 0;
      curHit = (curHit + dir + hits.length) % hits.length;
      goHit();
      return curHit + 1;
    },
    searchClear() {
      hits = [];
      hitSet = new Set();
      curHit = -1;
      render(true);
    },
    appearance() {
      const s = getSettings();
      return h(
        "div",
        { class: "flow-appearance" },
        h("div", { class: "setting-label", text: t("textSize") }),
        h("div", { class: "slider-row" }, h("span", { class: "a-small", text: "A" }), h("input", { type: "range", class: "range", min: 80, max: 200, step: 5, value: s.fontSize, "aria-label": t("textSize"), oninput: (e: Event) => { setSettings({ fontSize: parseFloat((e.target as HTMLInputElement).value) }); computePrefix(); render(true); } }), h("span", { class: "a-big", text: "A" })),
        h("label", { class: "switch-row" }, h("span", { text: t("freezeHeader") }), h("input", { type: "checkbox", class: "switch", ...(freeze ? { checked: "" } : {}), onchange: (e: Event) => { freeze = (e.target as HTMLInputElement).checked; render(true); } })),
      );
    },
    state: () => ({ pos: view.getPos(), sheet: active, row: topRow() }),
    applySettings() {
      computePrefix();
      render(true);
    },
    destroy() {
      ro.disconnect();
      cancelAnimationFrame(raf);
    },
  };

  function rebuildHitSet() {
    hitSet = new Set(hits.filter((x) => x.s === active).map((x) => key(x.r, x.c)));
  }
  function goHit() {
    const hit = hits[curHit];
    if (!hit) return;
    if (hit.s !== active) {
      setSheet(hit.s, false);
    }
    rebuildHitSet();
    scrollToCell(hit.r, hit.c);
  }

  freeze = looksLikeHeader(cur());
  computePrefix();
  renderTabs();
  requestAnimationFrame(() => {
    render(true);
    const r = ctx.meta.row ?? 0;
    if (r > 0) view.goMark({ id: "", label: "", pos: 0, row: r, sheet: active, ts: 0 });
  });
  void icon;
  return view;
}
