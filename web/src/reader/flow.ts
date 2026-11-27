import { fold, h } from "../ui/dom";
import { getSettings, setSettings, type Bookmark } from "../store";
import { t } from "../i18n";
import type { FlowDoc } from "../parsers/types";
import type { MarkInfo, ReaderView, TocItem, ViewContext } from "./types";

const FONTS = { serif: "'Iowan Old Style','Palatino Linotype',Palatino,Georgia,'Noto Serif',serif", sans: "system-ui,-apple-system,'Segoe UI',Roboto,'Helvetica Neue',sans-serif", mono: "ui-monospace,'SF Mono',Menlo,Consolas,'Liberation Mono',monospace" };
const COLS = { narrow: "34em", normal: "46em", wide: "100%" };

export function createFlowView(doc: FlowDoc, ctx: ViewContext): ReaderView {
  const root = h("div", { class: "flow-view" });
  const scroll = h("div", { class: "flow-scroll", tabindex: "0" });
  const col = h("div", { class: "flow-col" });
  if (doc.note) {
    const banner = h("div", { class: "note-banner" }, h("span", { text: doc.note }), h("button", { type: "button", class: "ib", "aria-label": t("close"), onclick: () => banner.remove(), text: "×" }));
    col.append(banner);
  }
  col.append(doc.root);
  scroll.append(col);
  root.append(scroll);

  const slides = () => Array.from(doc.root.querySelectorAll<HTMLElement>(".slide"));
  const maxScroll = () => Math.max(1, scroll.scrollHeight - scroll.clientHeight);
  const pos = () => Math.min(1, Math.max(0, scroll.scrollTop / maxScroll()));

  function applySettings() {
    const s = getSettings();
    const fam = doc.mono ? FONTS.mono : FONTS[s.font];
    root.style.setProperty("--fs", `${s.fontSize}%`);
    root.style.setProperty("--lh", String(s.lineHeight));
    root.style.setProperty("--fam", fam);
    root.style.setProperty("--col", COLS[s.margins]);
  }
  applySettings();

  // restauration de la position (réappliquée après le chargement des images)
  let userScrolled = false;
  const startPos = ctx.meta.pos ?? 0;
  const restore = () => {
    if (!userScrolled && startPos > 0 && startPos < 1) scroll.scrollTop = startPos * maxScroll();
  };
  requestAnimationFrame(() => {
    restore();
    setTimeout(restore, 250);
    setTimeout(restore, 900);
  });
  doc.root.addEventListener("load", restore, true);

  let raf = 0;
  scroll.addEventListener(
    "scroll",
    () => {
      userScrolled = true;
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        ctx.changed();
      });
    },
    { passive: true },
  );
  scroll.addEventListener("touchstart", () => (userScrolled = true), { passive: true });
  scroll.addEventListener("wheel", () => (userScrolled = true), { passive: true });

  function scrollToEl(el: Element) {
    userScrolled = true;
    const r = el.getBoundingClientRect();
    const sr = scroll.getBoundingClientRect();
    scroll.scrollTo({ top: scroll.scrollTop + r.top - sr.top - 72, behavior: "auto" });
  }

  root.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    const ext = target.closest<HTMLElement>("a.ext");
    if (ext) {
      e.preventDefault();
      ctx.link(ext.dataset.href ?? "");
      return;
    }
    const go = target.closest<HTMLElement>("[data-goto]");
    if (go) {
      e.preventDefault();
      const id = go.dataset.goto!;
      const dest = doc.root.querySelector(`[id="${CSS.escape(id)}"]`) ?? doc.root.querySelector(`[id="${id.replace(/"/g, "")}"]`);
      if (dest) scrollToEl(dest);
      return;
    }
    if (target.closest("summary,details,input,button,.note-banner")) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    ctx.tap();
  });
  root.addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && (e.target as HTMLElement).matches("a.ext,a.int")) (e.target as HTMLElement).click();
  });

  // ---- sommaire ----
  function headings(): HTMLElement[] {
    const sl = slides();
    if (sl.length) return sl;
    return Array.from(doc.root.querySelectorAll<HTMLElement>("h1,h2,h3,h4")).filter((x) => (x.textContent ?? "").trim());
  }

  // ---- recherche ----
  let hits: HTMLElement[] = [];
  let cur = -1;
  function clearHits() {
    for (const m of hits) {
      const p = m.parentNode;
      if (!p) continue;
      p.replaceChild(document.createTextNode(m.textContent ?? ""), m);
      p.normalize();
    }
    hits = [];
    cur = -1;
  }

  function runSearch(q: string): number {
    clearHits();
    const needle = fold(q.trim());
    if (!needle) return 0;
    const walker = document.createTreeWalker(doc.root, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if ((n.nodeValue ?? "").length >= needle.length) nodes.push(n as Text);
    let total = 0;
    for (const node of nodes) {
      const text = node.nodeValue ?? "";
      const f = fold(text);
      let from = 0;
      const ranges: number[] = [];
      for (;;) {
        const at = f.indexOf(needle, from);
        if (at < 0) break;
        ranges.push(at);
        from = at + needle.length;
        if (++total > 4000) break;
      }
      if (!ranges.length) continue;
      const frag = document.createDocumentFragment();
      let last = 0;
      for (const at of ranges) {
        if (at > last) frag.append(text.slice(last, at));
        const mark = h("mark", { class: "hit" }, text.slice(at, at + needle.length));
        hits.push(mark);
        frag.append(mark);
        last = at + needle.length;
      }
      if (last < text.length) frag.append(text.slice(last));
      node.parentNode?.replaceChild(frag, node);
      if (total > 4000) break;
    }
    return hits.length;
  }

  function focusHit() {
    hits.forEach((m, i) => m.classList.toggle("cur", i === cur));
    const m = hits[cur];
    if (!m) return;
    userScrolled = true;
    const r = m.getBoundingClientRect();
    const sr = scroll.getBoundingClientRect();
    scroll.scrollTo({ top: scroll.scrollTop + r.top - sr.top - sr.height / 3 });
    // déplie les <details> contenant le résultat (notes de diapositives)
    const d = m.closest("details");
    if (d) d.open = true;
  }

  function heading(): HTMLElement | null {
    const top = scroll.getBoundingClientRect().top + 90;
    let found: HTMLElement | null = null;
    for (const hd of headings()) {
      if (hd.getBoundingClientRect().top <= top) found = hd;
      else break;
    }
    return found;
  }

  const view: ReaderView = {
    el: root,
    getPos: pos,
    seekFrac(f) {
      userScrolled = true;
      scroll.scrollTop = f * maxScroll();
      ctx.changed();
    },
    label() {
      const sl = slides();
      if (sl.length) {
        const top = scroll.getBoundingClientRect().top + 120;
        let k = 0;
        sl.forEach((s, i) => {
          if (s.getBoundingClientRect().top <= top) k = i;
        });
        return `${t("slide", { n: k + 1 })} / ${sl.length}`;
      }
      return `${Math.round(pos() * 100)} %`;
    },
    step: () => 0.002,
    mark(): MarkInfo {
      const hd = heading();
      const text = (hd?.dataset.title ?? hd?.textContent ?? "").trim().replace(/\s+/g, " ");
      return { pos: pos(), label: text ? text.slice(0, 60) : `${Math.round(pos() * 100)} %` };
    },
    goMark: (b: Bookmark) => view.seekFrac(b.pos),
    isMarked: (list) => list.find((b) => Math.abs(b.pos - pos()) * maxScroll() < 90),
    async toc() {
      const items: TocItem[] = [];
      for (const hd of headings()) {
        const level = hd.classList.contains("slide") ? 0 : Math.max(0, parseInt(hd.tagName.slice(1), 10) - 1);
        const title = (hd.dataset.title ?? hd.textContent ?? "").trim().replace(/\s+/g, " ");
        items.push({ title: title.slice(0, 120), level, go: () => scrollToEl(hd) });
      }
      return items;
    },
    async search(q) {
      const n = runSearch(q);
      if (n) {
        const top = scroll.getBoundingClientRect().top;
        let first = hits.findIndex((m) => m.getBoundingClientRect().top >= top);
        if (first < 0) first = 0;
        cur = first;
        focusHit();
      }
      return n;
    },
    searchStep(dir) {
      if (!hits.length) return 0;
      cur = (cur + dir + hits.length) % hits.length;
      focusHit();
      return cur + 1;
    },
    searchClear: clearHits,
    appearance() {
      const s = getSettings();
      const chip = <T extends string>(name: string, value: T, labelText: string, current: T, set: (v: T) => void) =>
        h("button", { type: "button", class: `chip ${value === current ? "on" : ""}`, "aria-pressed": String(value === current), "data-g": name, onclick: (e: Event) => {
          set(value);
          const parent = (e.currentTarget as HTMLElement).parentElement!;
          parent.querySelectorAll(".chip").forEach((c) => {
            const on = c === e.currentTarget;
            c.classList.toggle("on", on);
            c.setAttribute("aria-pressed", String(on));
          });
        }, text: labelText });
      const slider = (value: number, min: number, max: number, step: number, onInput: (v: number) => void, label: string) =>
        h("input", { type: "range", class: "range", min, max, step, value, "aria-label": label, oninput: (e: Event) => onInput(parseFloat((e.target as HTMLInputElement).value)) });
      return h(
        "div",
        { class: "flow-appearance" },
        h("div", { class: "setting-label", text: t("textSize") }),
        h("div", { class: "slider-row" }, h("span", { class: "a-small", text: "A" }), slider(s.fontSize, 80, 240, 5, (v) => { setSettings({ fontSize: v }); applySettings(); }, t("textSize")), h("span", { class: "a-big", text: "A" })),
        doc.mono ? null : h("div", { class: "setting-label", text: t("font") }),
        doc.mono ? null : h("div", { class: "chips" }, chip("font", "serif", t("fontSerif"), s.font, (v) => { setSettings({ font: v }); applySettings(); }), chip("font", "sans", t("fontSans"), s.font, (v) => { setSettings({ font: v }); applySettings(); }), chip("font", "mono", t("fontMono"), s.font, (v) => { setSettings({ font: v }); applySettings(); })),
        h("div", { class: "setting-label", text: t("lineHeight") }),
        slider(s.lineHeight, 1.2, 2.2, 0.05, (v) => { setSettings({ lineHeight: v }); applySettings(); }, t("lineHeight")),
        h("div", { class: "setting-label", text: t("margins") }),
        h("div", { class: "chips" }, chip("m", "narrow", t("marginsNarrow"), s.margins, (v) => { setSettings({ margins: v }); applySettings(); }), chip("m", "normal", t("marginsNormal"), s.margins, (v) => { setSettings({ margins: v }); applySettings(); }), chip("m", "wide", t("marginsWide"), s.margins, (v) => { setSettings({ margins: v }); applySettings(); })),
      );
    },
    state: () => ({ pos: pos() }),
    applySettings,
    destroy() {
      cancelAnimationFrame(raf);
      doc.dispose?.();
    },
  };
  return view;
}
