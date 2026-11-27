import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { fold, h, icon } from "../ui/dom";
import { getSettings, setSettings, type Bookmark } from "../store";
import { t } from "../i18n";
import type { MarkInfo, ReaderView, TocItem, ViewContext } from "./types";

/* eslint-disable @typescript-eslint/no-explicit-any */
type PDFDoc = any;
type PDFPage = any;

type PageState = {
  i: number;
  ratio: number;
  el: HTMLElement;
  canvas: HTMLCanvasElement | null;
  textDiv: HTMLElement | null;
  links: HTMLElement | null;
  strs: string[] | null;
  divs: HTMLElement[] | null;
  state: "idle" | "rendering" | "done";
  key: string;
  unitW: number;
  token: number;
  task: { cancel(): void } | null;
};

type TextIndex = { joined: string; folded: string; starts: number[]; lens: number[] };
type Match = { page: number; start: number; end: number };

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 5;
const GAP = 10;
const SIDE = 8;
let workerReady = false;

function ensureWorker() {
  if (workerReady) return;
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("./pdf.worker.min.js", document.baseURI).href;
  workerReady = true;
}

export async function createPdfView(data: ArrayBuffer, ctx: ViewContext): Promise<ReaderView> {
  ensureWorker();
  const base = new URL("./pdfjs/", document.baseURI).href;
  let pdf: PDFDoc;
  let loadingTask: { destroy(): Promise<void> } | null = null;
  try {
    const task = pdfjs.getDocument({
      data: new Uint8Array(data),
      cMapUrl: `${base}cmaps/`,
      cMapPacked: true,
      standardFontDataUrl: `${base}standard_fonts/`,
      wasmUrl: `${base}wasm/`,
      iccUrl: `${base}iccs/`,
      isEvalSupported: false,
      enableXfa: false,
    } as any);
    loadingTask = task as unknown as { destroy(): Promise<void> };
    pdf = await task.promise;
  } catch (e: any) {
    if (e?.name === "PasswordException") throw new Error("Ce PDF est protégé par un mot de passe.");
    if (e?.name === "InvalidPDFException") throw new Error("Ce fichier PDF est endommagé ou illisible.");
    throw e;
  }
  const n: number = pdf.numPages;
  if (!n) throw new Error("Ce PDF ne contient aucune page.");

  const root = h("div", { class: "pdf-view" });
  const scroll = h("div", { class: "pdf-scroll", tabindex: "0" });
  const pagesEl = h("div", { class: "pdf-pages" });
  scroll.append(pagesEl);
  root.append(scroll);

  let zoom = ctx.meta.zoom && ctx.meta.zoom >= MIN_ZOOM && ctx.meta.zoom <= MAX_ZOOM ? ctx.meta.zoom : 1;
  let destroyed = false;
  const pages: PageState[] = [];
  let tops: number[] = [];
  let heights: number[] = [];
  let current = Math.min(Math.max(1, ctx.meta.page ?? 1), n);
  const rendered = new Set<number>();

  const cssW = () => Math.max(160, scroll.clientWidth - SIDE * 2) * zoom;

  for (let i = 0; i < n; i++) {
    const el = h("div", { class: "pdf-page", "data-i": String(i) });
    pages.push({ i, ratio: 1.414, el, canvas: null, textDiv: null, links: null, strs: null, divs: null, state: "idle", key: "", unitW: 0, token: 0, task: null });
    pagesEl.append(el);
  }

  function layout(keepAnchor = true) {
    const w = cssW();
    let anchor: { p: number; f: number } | null = null;
    if (keepAnchor && heights.length) {
      const p = pageAtOffset(scroll.scrollTop);
      anchor = { p, f: heights[p] ? (scroll.scrollTop - tops[p]) / heights[p] : 0 };
    }
    let y = GAP;
    tops = [];
    heights = [];
    const innerW = Math.max(scroll.clientWidth, w + SIDE * 2);
    pagesEl.style.width = `${innerW}px`;
    for (const ps of pages) {
      const hh = Math.round(w * ps.ratio);
      ps.el.style.width = `${Math.round(w)}px`;
      ps.el.style.height = `${hh}px`;
      if (ps.unitW) ps.el.style.setProperty("--scale-factor", String(w / ps.unitW));
      tops.push(y);
      heights.push(hh);
      y += hh + GAP;
    }
    pagesEl.style.height = `${y}px`;
    if (anchor) scroll.scrollTop = tops[anchor.p] + anchor.f * heights[anchor.p];
  }

  function pageAtOffset(y: number): number {
    let lo = 0;
    let hi = pages.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (tops[mid] - GAP / 2 <= y) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  // ---- tailles réelles des pages (en tâche de fond) ----
  async function measureAll() {
    for (let i = 0; i < n && !destroyed; i += 1) {
      const page: PDFPage = await pdf.getPage(i + 1);
      const [x0, y0, x1, y1] = page.view as number[];
      const rot = ((page.rotate % 360) + 360) % 360;
      const w = Math.abs(x1 - x0);
      const hgt = Math.abs(y1 - y0);
      const ratio = rot === 90 || rot === 270 ? w / hgt : hgt / w;
      page.cleanup?.();
      if (Math.abs(ratio - pages[i].ratio) > 0.002) {
        pages[i].ratio = ratio;
        scheduleRelayout();
      }
      if (i % 25 === 24) await new Promise((r) => setTimeout(r, 0));
    }
  }
  let relayoutTimer = 0;
  function scheduleRelayout() {
    if (relayoutTimer) return;
    relayoutTimer = window.setTimeout(() => {
      relayoutTimer = 0;
      if (destroyed) return;
      layout(true);
      pumpVisible();
    }, 120);
  }

  // ---- rendu ----
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) if (e.isIntersecting) void renderPage(pages[Number((e.target as HTMLElement).dataset.i)]);
    },
    { root: scroll, rootMargin: "100% 0px 100% 0px" },
  );
  pages.forEach((p) => io.observe(p.el));

  function pumpVisible() {
    const top = scroll.scrollTop - scroll.clientHeight;
    const bottom = scroll.scrollTop + scroll.clientHeight * 2;
    for (let i = pageAtOffset(Math.max(0, top)); i < n && tops[i] < bottom; i++) void renderPage(pages[i]);
  }

  function release(ps: PageState) {
    ps.task?.cancel();
    ps.task = null;
    ps.token++;
    ps.canvas?.remove();
    ps.textDiv?.remove();
    ps.links?.remove();
    ps.canvas = ps.textDiv = ps.links = null;
    ps.strs = ps.divs = null;
    ps.state = "idle";
    ps.key = "";
    rendered.delete(ps.i);
  }

  async function renderPage(ps: PageState) {
    if (destroyed) return;
    const w = cssW();
    const key = `${Math.round(w)}`;
    if (ps.state === "done" && ps.key === key) return;
    if (ps.state === "rendering" && ps.key === key) return;
    ps.task?.cancel();
    const token = ++ps.token;
    ps.state = "rendering";
    ps.key = key;
    try {
      const page: PDFPage = await pdf.getPage(ps.i + 1);
      if (token !== ps.token || destroyed) return;
      const unit = page.getViewport({ scale: 1 });
      const scale = w / unit.width;
      const view = page.getViewport({ scale });
      let ratio = Math.min(window.devicePixelRatio || 1, 2.5);
      const area = view.width * view.height;
      if (area * ratio * ratio > 9e6) ratio = Math.max(1, Math.sqrt(9e6 / area));
      const canvas = document.createElement("canvas");
      const scaled = page.getViewport({ scale: scale * ratio });
      canvas.width = Math.floor(scaled.width);
      canvas.height = Math.floor(scaled.height);
      canvas.className = "pdf-canvas";
      const task = page.render({ canvas, viewport: scaled });
      ps.task = task;
      try {
        await task.promise;
      } catch (e: any) {
        if (e?.name === "RenderingCancelledException") return;
        throw e;
      }
      if (token !== ps.token || destroyed) return;
      const real = ps.el;
      const trueRatio = unit.height / unit.width;
      if (Math.abs(trueRatio - ps.ratio) > 0.002) {
        ps.ratio = trueRatio;
        scheduleRelayout();
      }
      ps.unitW = unit.width;
      real.style.setProperty("--scale-factor", String(scale));
      ps.canvas?.remove();
      ps.canvas = canvas;
      real.prepend(canvas);

      // calque de texte (sélection, recherche)
      const textDiv = h("div", { class: "textLayer" });
      real.append(textDiv);
      const tl = new (pdfjs as any).TextLayer({ textContentSource: page.streamTextContent(), container: textDiv, viewport: view });
      await tl.render();
      if (token !== ps.token || destroyed) {
        textDiv.remove();
        return;
      }
      ps.textDiv?.remove();
      ps.textDiv = textDiv;
      ps.strs = tl.textContentItemsStr as string[];
      ps.divs = tl.textDivs as HTMLElement[];
      applyMarks(ps);

      // liens
      void buildLinks(ps, page, view, token);
      ps.state = "done";
      rendered.add(ps.i);
      trimRendered();
      page.cleanup?.();
    } catch (e) {
      if (ps.token === token) ps.state = "idle";
      if (!destroyed) console.warn("PDF page", ps.i + 1, e);
    }
  }

  function trimRendered() {
    if (rendered.size <= 7) return;
    const far = [...rendered].sort((a, b) => Math.abs(b - (current - 1)) - Math.abs(a - (current - 1)));
    while (rendered.size > 7 && far.length) release(pages[far.shift()!]);
  }

  async function buildLinks(ps: PageState, page: PDFPage, view: any, token: number) {
    let annots: any[] = [];
    try {
      annots = await page.getAnnotations({ intent: "display" });
    } catch {
      return;
    }
    if (token !== ps.token || destroyed) return;
    const layer = h("div", { class: "pdf-links" });
    for (const a of annots) {
      if (a.subtype !== "Link" || !a.rect) continue;
      const url: string | undefined = a.url || a.unsafeUrl;
      if (!url && !a.dest) continue;
      const [x1, y1, x2, y2] = view.convertToViewportRectangle(a.rect) as number[];
      const link = h("a", {
        class: "plink",
        role: "link",
        tabindex: "0",
        style: `left:${Math.min(x1, x2)}px;top:${Math.min(y1, y2)}px;width:${Math.abs(x2 - x1)}px;height:${Math.abs(y2 - y1)}px`,
      });
      link.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (url) ctx.link(url);
        else void goDest(a.dest);
      });
      layer.append(link);
    }
    ps.links?.remove();
    ps.links = layer;
    ps.el.append(layer);
  }

  async function goDest(dest: any) {
    try {
      const d = typeof dest === "string" ? await pdf.getDestination(dest) : dest;
      if (!Array.isArray(d)) return;
      const ref = d[0];
      const idx = typeof ref === "number" ? ref : await pdf.getPageIndex(ref);
      goPage(idx + 1);
    } catch {
      /* destination invalide */
    }
  }

  // ---- navigation ----
  function goPage(num: number, smooth = false) {
    const p = Math.min(Math.max(1, Math.round(num)), n);
    scroll.scrollTo({ top: tops[p - 1] - GAP, behavior: smooth ? "smooth" : "auto" });
    updateCurrent();
  }

  function updateCurrent() {
    const p = pageAtOffset(scroll.scrollTop + scroll.clientHeight * 0.3) + 1;
    if (p !== current) {
      current = p;
      ctx.changed();
    }
  }
  let scrollRaf = 0;
  scroll.addEventListener(
    "scroll",
    () => {
      if (scrollRaf) return;
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = 0;
        updateCurrent();
        ctx.changed();
      });
    },
    { passive: true },
  );

  // ---- zoom ----
  function setZoom(next: number, fx?: number, fy?: number) {
    next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(next * 100) / 100));
    if (next === zoom) return;
    const rect = scroll.getBoundingClientRect();
    const px = fx ?? rect.width / 2;
    const py = fy ?? rect.height / 2;
    const oldW = cssW();
    const oldInner = Math.max(scroll.clientWidth, oldW + SIDE * 2);
    const oldLeft = (oldInner - oldW) / 2;
    const docXFrac = (scroll.scrollLeft + px - oldLeft) / oldW;
    const p = pageAtOffset(scroll.scrollTop + py);
    const yFrac = heights[p] ? (scroll.scrollTop + py - tops[p]) / heights[p] : 0;
    zoom = next;
    layout(false);
    const newW = cssW();
    const newInner = Math.max(scroll.clientWidth, newW + SIDE * 2);
    const newLeft = (newInner - newW) / 2;
    scroll.scrollLeft = Math.max(0, newLeft + docXFrac * newW - px);
    scroll.scrollTop = Math.max(0, tops[p] + yFrac * heights[p] - py);
    pumpVisible();
    updateCurrent();
    ctx.changed();
    syncAppearance?.();
  }

  // pincement à deux doigts
  let pinch: { d0: number; z0: number; fx: number; fy: number; s: number } | null = null;
  const dist = (a: Touch, b: Touch) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  scroll.addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length === 2) {
        const r = scroll.getBoundingClientRect();
        pinch = {
          d0: dist(e.touches[0], e.touches[1]),
          z0: zoom,
          fx: (e.touches[0].clientX + e.touches[1].clientX) / 2 - r.left,
          fy: (e.touches[0].clientY + e.touches[1].clientY) / 2 - r.top,
          s: 1,
        };
        pagesEl.style.transformOrigin = `${scroll.scrollLeft + pinch.fx}px ${scroll.scrollTop + pinch.fy}px`;
      }
    },
    { passive: true },
  );
  scroll.addEventListener(
    "touchmove",
    (e) => {
      if (pinch && e.touches.length === 2) {
        e.preventDefault();
        const s = dist(e.touches[0], e.touches[1]) / pinch.d0;
        pinch.s = Math.min(MAX_ZOOM / pinch.z0, Math.max(MIN_ZOOM / pinch.z0, s));
        pagesEl.style.transform = `scale(${pinch.s})`;
      }
    },
    { passive: false },
  );
  const endPinch = () => {
    if (!pinch) return;
    const { z0, s, fx, fy } = pinch;
    pinch = null;
    pagesEl.style.transform = "";
    pagesEl.style.transformOrigin = "";
    setZoom(z0 * s, fx, fy);
  };
  scroll.addEventListener("touchend", (e) => {
    if (pinch && e.touches.length < 2) endPinch();
  });
  scroll.addEventListener("touchcancel", endPinch);
  scroll.addEventListener(
    "wheel",
    (e) => {
      if (e.ctrlKey) {
        e.preventDefault();
        const r = scroll.getBoundingClientRect();
        setZoom(zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1), e.clientX - r.left, e.clientY - r.top);
      }
    },
    { passive: false },
  );
  scroll.addEventListener("keydown", (e) => {
    if (e.target instanceof HTMLInputElement) return;
    if (e.key === "+" || e.key === "=") setZoom(zoom * 1.2);
    else if (e.key === "-") setZoom(zoom / 1.2);
    else if (e.key === "0") setZoom(1);
  });

  // tap / double tap
  let lastTap = 0;
  let lastX = 0;
  let lastY = 0;
  let tapTimer = 0;
  scroll.addEventListener("click", (e) => {
    if ((e.target as HTMLElement).closest(".plink")) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && String(sel).length > 0) return;
    const now = Date.now();
    const r = scroll.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    if (now - lastTap < 300 && Math.hypot(x - lastX, y - lastY) < 40) {
      clearTimeout(tapTimer);
      lastTap = 0;
      setZoom(zoom > 1.05 ? 1 : 2.2, x, y);
      return;
    }
    lastTap = now;
    lastX = x;
    lastY = y;
    clearTimeout(tapTimer);
    tapTimer = window.setTimeout(() => ctx.tap(), 260);
  });

  const ro = new ResizeObserver(() => {
    if (destroyed) return;
    if (Math.abs(scroll.clientWidth - lastWidth) > 2) {
      lastWidth = scroll.clientWidth;
      layout(true);
      pumpVisible();
    }
  });
  let lastWidth = 0;

  // ---- recherche ----
  const index: (TextIndex | null)[] = new Array(n).fill(null);
  let indexing: Promise<void> | null = null;
  let matches: Match[] = [];
  let cur = -1;
  let query = "";
  const marked = new Set<HTMLElement>();

  function buildIndex(): Promise<void> {
    if (indexing) return indexing;
    indexing = (async () => {
      for (let i = 0; i < n && !destroyed; i++) {
        const page: PDFPage = await pdf.getPage(i + 1);
        const tc = await page.getTextContent();
        let joined = "";
        const starts: number[] = [];
        const lens: number[] = [];
        for (const it of tc.items as any[]) {
          if (typeof it.str !== "string") continue;
          starts.push(joined.length);
          lens.push(it.str.length);
          joined += it.str;
          if (it.hasEOL) joined += " ";
        }
        index[i] = { joined, folded: fold(joined), starts, lens };
        page.cleanup?.();
        if (i % 20 === 19) await new Promise((r) => setTimeout(r, 0));
      }
    })();
    return indexing;
  }

  function clearMarks() {
    for (const d of marked) d.textContent = d.dataset.raw ?? d.textContent;
    marked.clear();
  }

  function applyMarks(ps: PageState) {
    if (!matches.length || !ps.divs || !ps.strs) return;
    const idx = index[ps.i];
    if (!idx) return;
    for (let m = 0; m < matches.length; m++) {
      const match = matches[m];
      if (match.page !== ps.i) continue;
      for (let k = 0; k < ps.divs.length && k < idx.starts.length; k++) {
        const s = idx.starts[k];
        const e = s + idx.lens[k];
        if (e <= match.start || s >= match.end || idx.lens[k] === 0) continue;
        const div = ps.divs[k];
        if (!div.dataset.raw) div.dataset.raw = ps.strs[k];
        const a = Math.max(match.start, s) - s;
        const b = Math.min(match.end, e) - s;
        wrapRange(div, a, b, m === cur);
        marked.add(div);
      }
    }
  }

  function wrapRange(div: HTMLElement, a: number, b: number, isCur: boolean) {
    // applique une marque sur [a,b[ du texte brut ; gère plusieurs marques dans un même div
    const raw = div.dataset.raw ?? div.textContent ?? "";
    const ranges: [number, number, boolean][] = JSON.parse(div.dataset.ranges ?? "[]");
    ranges.push([a, b, isCur]);
    ranges.sort((x, y) => x[0] - y[0]);
    div.dataset.ranges = JSON.stringify(ranges);
    div.textContent = "";
    let pos = 0;
    for (const [s, e, c] of ranges) {
      if (s > pos) div.append(raw.slice(pos, s));
      div.append(h("mark", { class: `hit${c ? " cur" : ""}` }, raw.slice(s, e)));
      pos = e;
    }
    if (pos < raw.length) div.append(raw.slice(pos));
  }

  function resetMarkState() {
    for (const d of marked) {
      d.textContent = d.dataset.raw ?? "";
      delete d.dataset.ranges;
    }
    marked.clear();
  }

  function repaintMarks() {
    resetMarkState();
    for (const p of rendered) applyMarks(pages[p]);
  }

  async function revealCurrent() {
    if (cur < 0) return;
    const m = matches[cur];
    const ps = pages[m.page];
    goPage(m.page + 1);
    await renderPage(ps);
    repaintMarks();
    const el = ps.el.querySelector<HTMLElement>("mark.cur");
    if (el) {
      const r = el.getBoundingClientRect();
      const sr = scroll.getBoundingClientRect();
      scroll.scrollBy({ top: r.top - sr.top - sr.height / 3, left: r.left - sr.left - sr.width / 2 + r.width / 2 });
    }
  }

  const view: ReaderView = {
    el: root,
    getPos: () => (n > 1 ? (current - 1) / (n - 1) : 0),
    seekFrac: (f) => goPage(1 + f * (n - 1)),
    label: () => t("pageOf", { n: current, total: n }),
    step: () => (n > 1 ? 1 / (n - 1) : 1),
    mark(): MarkInfo {
      return { pos: view.getPos(), page: current, label: t("page", { n: current }) };
    },
    goMark: (b: Bookmark) => goPage(b.page ?? 1 + b.pos * (n - 1), true),
    isMarked: (list) => list.find((b) => b.page === current),
    async toc() {
      const outline: any[] | null = await pdf.getOutline();
      const items: TocItem[] = [];
      const walk = (nodes: any[], level: number) => {
        for (const o of nodes) {
          items.push({ title: String(o.title || "—").trim() || "—", level, go: () => (o.url ? ctx.link(o.url) : goDest(o.dest)) });
          if (o.items?.length) walk(o.items, level + 1);
        }
      };
      if (outline) walk(outline, 0);
      return items;
    },
    async search(q) {
      query = q;
      const needle = fold(q.trim().replace(/\s+/g, " "));
      matches = [];
      cur = -1;
      resetMarkState();
      if (!needle) return 0;
      await buildIndex();
      for (let i = 0; i < n; i++) {
        const idx = index[i];
        if (!idx) continue;
        let from = 0;
        for (;;) {
          const at = idx.folded.indexOf(needle, from);
          if (at < 0) break;
          matches.push({ page: i, start: at, end: at + needle.length });
          from = at + needle.length;
          if (matches.length > 5000) break;
        }
        if (matches.length > 5000) break;
      }
      if (matches.length) {
        // commence au premier résultat à partir de la page courante
        const first = matches.findIndex((m) => m.page >= current - 1);
        cur = first < 0 ? 0 : first;
        await revealCurrent();
      }
      return matches.length;
    },
    searchStep(dir) {
      if (!matches.length) return 0;
      cur = (cur + dir + matches.length) % matches.length;
      void revealCurrent();
      return cur + 1;
    },
    searchClear() {
      matches = [];
      cur = -1;
      query = "";
      resetMarkState();
    },
    appearance() {
      return buildAppearance();
    },
    state: () => ({ pos: view.getPos(), page: current, pages: n, zoom }),
    applySettings() {
      applyTone();
    },
    destroy() {
      destroyed = true;
      io.disconnect();
      ro.disconnect();
      clearTimeout(tapTimer);
      clearTimeout(relayoutTimer);
      for (const p of pages) p.task?.cancel();
      void loadingTask?.destroy().catch(() => undefined);
    },
  };

  // ---- apparence ----
  let syncAppearance: (() => void) | null = null;
  function buildAppearance(): HTMLElement {
    const label = h("span", { class: "zoom-val" });
    const sync = () => (label.textContent = `${Math.round(zoom * 100)} %`);
    syncAppearance = sync;
    sync();
    const btn = (ic: "zoomin" | "zoomout", lab: string, fn: () => void) => h("button", { type: "button", class: "ib", "aria-label": lab, title: lab, onclick: fn }, icon(ic));
    const invertRow = h(
      "label",
      { class: "switch-row" },
      h("span", { text: t("pdfInvert") }),
      h("input", {
        type: "checkbox",
        class: "switch",
        ...(getSettings().pdfInvert ? { checked: "" } : {}),
        onchange: (e: Event) => {
          setSettings({ pdfInvert: (e.target as HTMLInputElement).checked });
          applyTone();
        },
      }),
    );
    return h(
      "div",
      { class: "pdf-appearance" },
      h("div", { class: "setting-label", text: t("zoom") }),
      h("div", { class: "zoom-row" }, btn("zoomout", t("zoomOut"), () => setZoom(zoom / 1.25)), label, btn("zoomin", t("zoomIn"), () => setZoom(zoom * 1.25)), h("button", { type: "button", class: "btn ghost small", text: t("fitWidth"), onclick: () => setZoom(1) })),
      invertRow,
    );
  }

  function applyTone() {
    const theme = document.documentElement.dataset.theme ?? "light";
    const dark = theme === "dark" || theme === "black";
    root.dataset.invert = dark && getSettings().pdfInvert ? "1" : "";
    root.dataset.tone = theme;
  }
  applyTone();

  // démarrage
  requestAnimationFrame(() => {
    lastWidth = scroll.clientWidth;
    layout(false);
    ro.observe(scroll);
    goPage(current);
    pumpVisible();
    void measureAll();
  });

  return view;
}
