import JSZip from "jszip";
import type { FlowDoc } from "./types";
import { descendants, h, kid, kids, parseRels, parseXml, resolvePath, yieldToUi, zipImageUrl, zipText, type Rel } from "./util";

type Style = { name: string; basedOn?: string; outline?: number; numId?: string; ilvl?: number };
type LvlInfo = { fmt: string; start: number };

type Ctx = {
  rels: Map<string, Rel>;
  media: Map<string, string>;
  styles: Map<string, Style>;
  abstractOf: Map<string, string>;
  levels: Map<string, Map<number, LvlInfo>>;
  counters: Map<string, number>;
  footnotes: Map<string, Element>;
  usedNotes: string[];
};

const val = (n: Element | null | undefined, attr = "w:val") => n?.getAttribute(attr) ?? null;
const on = (n: Element | null) => n != null && !["0", "false", "off"].includes(val(n) ?? "1");

function headingLevel(ctx: Ctx, styleId: string | null): number | null {
  let id = styleId;
  for (let guard = 0; id && guard < 10; guard++) {
    const st = ctx.styles.get(id);
    if (!st) return null;
    const m = /^heading\s*(\d)/i.exec(st.name);
    if (m) return Math.min(6, parseInt(m[1], 10));
    if (/^title$/i.test(st.name)) return 1;
    if (st.outline != null && st.outline < 6) return st.outline + 1;
    id = st.basedOn ?? null;
  }
  return null;
}

function styleInfo(ctx: Ctx, styleId: string | null): { numId?: string; ilvl?: number; name: string } {
  let id = styleId;
  let name = "";
  for (let guard = 0; id && guard < 10; guard++) {
    const st = ctx.styles.get(id);
    if (!st) break;
    if (!name) name = st.name;
    if (st.numId) return { numId: st.numId, ilvl: st.ilvl ?? 0, name };
    id = st.basedOn ?? null;
  }
  return { name };
}

function parseStyles(xml: string | null): Map<string, Style> {
  const map = new Map<string, Style>();
  if (!xml) return map;
  const doc = parseXml(xml);
  for (const s of descendants(doc, "style")) {
    const id = s.getAttribute("w:styleId");
    if (!id) continue;
    const ppr = kid(s, "pPr");
    const numPr = kid(ppr, "numPr");
    const ol = val(kid(ppr, "outlineLvl"));
    map.set(id, {
      name: val(kid(s, "name")) ?? id,
      basedOn: val(kid(s, "basedOn")) ?? undefined,
      outline: ol != null ? parseInt(ol, 10) : undefined,
      numId: val(kid(numPr, "numId")) ?? undefined,
      ilvl: val(kid(numPr, "ilvl")) != null ? parseInt(val(kid(numPr, "ilvl"))!, 10) : undefined,
    });
  }
  return map;
}

function parseNumbering(xml: string | null, ctx: Ctx) {
  if (!xml) return;
  const doc = parseXml(xml);
  for (const a of descendants(doc, "abstractNum")) {
    const id = a.getAttribute("w:abstractNumId") ?? "";
    const lv = new Map<number, LvlInfo>();
    for (const l of kids(a, "lvl")) {
      lv.set(parseInt(l.getAttribute("w:ilvl") ?? "0", 10), {
        fmt: val(kid(l, "numFmt")) ?? "decimal",
        start: parseInt(val(kid(l, "start")) ?? "1", 10),
      });
    }
    ctx.levels.set(id, lv);
  }
  for (const n of descendants(doc, "num")) {
    const id = n.getAttribute("w:numId") ?? "";
    const a = val(kid(n, "abstractNumId"));
    if (a != null) ctx.abstractOf.set(id, a);
  }
}

const OL_TYPE: Record<string, string> = {
  decimal: "1",
  decimalZero: "1",
  lowerLetter: "a",
  upperLetter: "A",
  lowerRoman: "i",
  upperRoman: "I",
};

function listLevel(ctx: Ctx, numId: string, ilvl: number): LvlInfo {
  const abs = ctx.abstractOf.get(numId);
  return (abs != null && ctx.levels.get(abs)?.get(ilvl)) || { fmt: "bullet", start: 1 };
}

class ListBuilder {
  stack: { el: HTMLElement; numId: string; ordered: boolean }[] = [];
  constructor(
    private out: HTMLElement,
    private ctx: Ctx,
  ) {}
  reset() {
    this.stack = [];
  }
  add(numId: string, ilvl: number): HTMLLIElement {
    const { ctx } = this;
    const info = listLevel(ctx, numId, ilvl);
    const ordered = info.fmt !== "bullet" && info.fmt !== "none";
    while (this.stack.length > ilvl + 1) this.stack.pop();
    const top = this.stack[ilvl];
    if (top && (top.numId !== numId || top.ordered !== ordered)) this.stack.length = ilvl;
    while (this.stack.length < ilvl + 1) {
      const depth = this.stack.length;
      const isTarget = depth === ilvl;
      const o = isTarget ? ordered : false;
      const key = `${numId}:${depth}`;
      const list = h(o ? "ol" : "ul");
      if (o) {
        list.setAttribute("type", OL_TYPE[info.fmt] ?? "1");
        const start = info.start + (ctx.counters.get(key) ?? 0);
        if (start !== 1) list.setAttribute("start", String(start));
      }
      const parent = depth === 0 ? this.out : this.stack[depth - 1].el;
      const host = depth === 0 ? parent : (parent.lastElementChild ?? parent);
      host.append(list);
      this.stack.push({ el: list, numId, ordered: o });
    }
    const li = h("li");
    this.stack[ilvl].el.append(li);
    const key = `${numId}:${ilvl}`;
    ctx.counters.set(key, (ctx.counters.get(key) ?? 0) + 1);
    for (let d = ilvl + 1; d < 9; d++) ctx.counters.delete(`${numId}:${d}`);
    return li;
  }
}

function wrapRun(node: Node, rpr: Element | null): Node {
  if (!rpr) return node;
  let n: Node = node;
  const va = val(kid(rpr, "vertAlign"));
  if (va === "superscript") n = h("sup", null, n as never);
  else if (va === "subscript") n = h("sub", null, n as never);
  if (on(kid(rpr, "strike")) || on(kid(rpr, "dstrike"))) n = h("s", null, n as never);
  const u = kid(rpr, "u");
  if (u && val(u) !== "none") n = h("u", null, n as never);
  if (on(kid(rpr, "i"))) n = h("em", null, n as never);
  if (on(kid(rpr, "b"))) n = h("strong", null, n as never);
  const hl = kid(rpr, "highlight");
  if (hl && val(hl) !== "none") n = h("mark", { class: "hl" }, n as never);
  if (kid(rpr, "smallCaps") && on(kid(rpr, "smallCaps"))) n = h("span", { class: "sc" }, n as never);
  return n;
}

function renderImages(run: Element, ctx: Ctx): Node[] {
  const out: Node[] = [];
  for (const blip of descendants(run, "blip")) {
    const rid = blip.getAttribute("r:embed") ?? blip.getAttribute("r:link");
    const rel = rid ? ctx.rels.get(rid) : undefined;
    const url = rel ? ctx.media.get(rel.target) : undefined;
    if (!url) {
      out.push(h("span", { class: "img-missing" }, "[image]"));
      continue;
    }
    let alt = "";
    let width = 0;
    let anc: Element | null = blip.parentElement;
    for (let i = 0; i < 6 && anc; i++, anc = anc.parentElement) {
      if (anc.localName === "inline" || anc.localName === "anchor") {
        const ext = kid(anc, "extent");
        width = Math.round(parseInt(ext?.getAttribute("cx") ?? "0", 10) / 9525);
        alt = val(kid(anc, "docPr"), "descr") ?? "";
        break;
      }
    }
    const img = h("img", { src: url, alt, loading: "lazy" });
    if (width > 0) img.style.width = `${width}px`;
    img.style.maxWidth = "100%";
    out.push(img);
  }
  for (const im of descendants(run, "imagedata")) {
    const rid = im.getAttribute("r:id");
    const rel = rid ? ctx.rels.get(rid) : undefined;
    const url = rel ? ctx.media.get(rel.target) : undefined;
    if (url) out.push(h("img", { src: url, alt: "", style: "max-width:100%" }));
  }
  return out;
}

function renderRun(run: Element, parent: Node, ctx: Ctx, post: HTMLElement[]) {
  const rpr = kid(run, "rPr");
  const rstyle = val(kid(rpr, "rStyle"));
  const forced: Element | null = rpr;
  let text = "";
  const flush = () => {
    if (!text) return;
    let node: Node = document.createTextNode(text);
    node = wrapRun(node, forced);
    if (rstyle && /^(strong)$/i.test(ctx.styles.get(rstyle)?.name ?? "")) node = h("strong", null, node as never);
    if (rstyle && /^(emphasis)$/i.test(ctx.styles.get(rstyle)?.name ?? "")) node = h("em", null, node as never);
    parent.appendChild(node);
    text = "";
  };
  for (let c = run.firstElementChild; c; c = c.nextElementSibling) {
    switch (c.localName) {
      case "t":
        text += c.textContent ?? "";
        break;
      case "tab":
      case "ptab":
        text += "\t";
        break;
      case "noBreakHyphen":
        text += "‑";
        break;
      case "br":
      case "cr":
        flush();
        if (val(c, "w:type") === "page") parent.appendChild(h("span", { class: "pagebreak" }));
        else parent.appendChild(h("br"));
        break;
      case "drawing":
      case "pict": {
        flush();
        for (const n of renderImages(c, ctx)) parent.appendChild(n);
        for (const tb of descendants(c, "txbxContent")) {
          const box = h("div", { class: "textbox" });
          renderBlocks(tb, box, ctx);
          post.push(box);
        }
        break;
      }
      case "footnoteReference":
      case "endnoteReference": {
        flush();
        const id = val(c, "w:id");
        if (id && ctx.footnotes.has(id)) {
          if (!ctx.usedNotes.includes(id)) ctx.usedNotes.push(id);
          const n = ctx.usedNotes.indexOf(id) + 1;
          parent.appendChild(h("sup", null, h("a", { class: "fnref", "data-goto": `fn_${id}`, id: `fnref_${id}` }, String(n))));
        }
        break;
      }
      case "sym": {
        const code = parseInt(val(c, "w:char") ?? "0", 16);
        if (code) text += String.fromCharCode(code > 0xf000 ? code - 0xf000 : code);
        break;
      }
      default:
        break;
    }
  }
  flush();
}

function renderInline(node: Element, parent: Node, ctx: Ctx, post: HTMLElement[]) {
  for (let c = node.firstElementChild; c; c = c.nextElementSibling) {
    switch (c.localName) {
      case "r":
        renderRun(c, parent, ctx, post);
        break;
      case "hyperlink": {
        const rid = c.getAttribute("r:id");
        const anchor = val(c, "w:anchor");
        let a: HTMLElement;
        if (rid) {
          const rel = ctx.rels.get(rid);
          a = h("a", { class: "ext", "data-href": rel?.target ?? "", role: "link", tabindex: 0 });
        } else a = h("a", { class: "int", "data-goto": `bm_${anchor ?? ""}`, role: "link", tabindex: 0 });
        renderInline(c, a, ctx, post);
        parent.appendChild(a);
        break;
      }
      case "bookmarkStart": {
        const name = val(c, "w:name");
        if (name && !name.startsWith("_GoBack")) parent.appendChild(h("a", { id: `bm_${name}`, class: "anchor" }));
        break;
      }
      case "ins":
      case "smartTag":
      case "fldSimple":
      case "sdtContent":
      case "customXml":
        renderInline(c, parent, ctx, post);
        break;
      case "sdt":
        renderInline(kid(c, "sdtContent") ?? c, parent, ctx, post);
        break;
      case "AlternateContent": {
        const choice = kid(c, "Choice") ?? kid(c, "Fallback");
        if (choice) renderInline(choice, parent, ctx, post);
        break;
      }
      default:
        break;
    }
  }
}

function renderParagraph(p: Element, ctx: Ctx, lists: ListBuilder, out: HTMLElement) {
  const ppr = kid(p, "pPr");
  const styleId = val(kid(ppr, "pStyle"));
  const si = styleInfo(ctx, styleId);
  const level = headingLevel(ctx, styleId) ?? (kid(ppr, "outlineLvl") && parseInt(val(kid(ppr, "outlineLvl"))!, 10) < 6 ? parseInt(val(kid(ppr, "outlineLvl"))!, 10) + 1 : null);
  const numPr = kid(ppr, "numPr");
  let numId = val(kid(numPr, "numId")) ?? si.numId ?? null;
  let ilvl = parseInt(val(kid(numPr, "ilvl")) ?? String(si.ilvl ?? 0), 10);
  const nameLow = si.name.toLowerCase();
  if (numId == null && /^list (bullet|number)/.test(nameLow)) {
    numId = `__${nameLow.includes("number") ? "n" : "b"}`;
    ilvl = Math.max(0, parseInt(/(\d)$/.exec(nameLow)?.[1] ?? "1", 10) - 1);
    if (!ctx.abstractOf.has(numId)) {
      ctx.abstractOf.set(numId, numId);
      ctx.levels.set(numId, new Map([[ilvl, { fmt: nameLow.includes("number") ? "decimal" : "bullet", start: 1 }]]));
    }
    if (!ctx.levels.get(numId)!.has(ilvl)) ctx.levels.get(numId)!.set(ilvl, { fmt: nameLow.includes("number") ? "decimal" : "bullet", start: 1 });
  }
  const post: HTMLElement[] = [];
  let el: HTMLElement;
  let isList = false;
  if (level != null && !numId) {
    el = h(("h" + level) as "h1");
    if (/^title$/i.test(si.name)) el.classList.add("title");
  } else if (numId && numId !== "0") {
    isList = true;
    el = lists.add(numId, ilvl);
    if (level != null) el.classList.add("li-h");
  } else {
    el = /quote|citation/i.test(nameLow) ? h("blockquote") : h("p");
    if (/^subtitle$/i.test(si.name)) el.classList.add("subtitle");
  }
  if (!isList) lists.reset();
  const jc = val(kid(ppr, "jc"));
  if (jc === "center") el.style.textAlign = "center";
  else if (jc === "right" || jc === "end") el.style.textAlign = "right";
  else if (jc === "both" || jc === "distribute") el.style.textAlign = "justify";
  renderInline(p, el, ctx, post);
  if (!isList) {
    if (!el.textContent?.trim() && !el.querySelector("img,.pagebreak,a.anchor")) {
      el.classList.add("empty");
      if (!el.firstChild) el.append(h("br"));
    }
    out.append(el);
  }
  for (const x of post) out.append(x);
}

function renderTable(tbl: Element, ctx: Ctx): HTMLElement {
  const table = h("table", { class: "wtable" });
  const pending = new Map<number, HTMLTableCellElement>();
  for (const tr of kids(tbl, "tr")) {
    const isHeader = !!kid(kid(tr, "trPr"), "tblHeader");
    const row = h("tr");
    let col = 0;
    for (const tc of kids(tr, "tc")) {
      const tcPr = kid(tc, "tcPr");
      const span = parseInt(val(kid(tcPr, "gridSpan")) ?? "1", 10) || 1;
      const vm = kid(tcPr, "vMerge");
      if (vm && val(vm) !== "restart") {
        const origin = pending.get(col);
        if (origin) origin.rowSpan = (origin.rowSpan || 1) + 1;
        col += span;
        continue;
      }
      const cell = h(isHeader ? "th" : "td");
      if (span > 1) cell.colSpan = span;
      const shd = val(kid(tcPr, "shd"), "w:fill");
      if (shd && shd !== "auto" && /^[0-9a-f]{6}$/i.test(shd) && shd.toLowerCase() !== "ffffff") {
        cell.style.setProperty("--cellbg", `#${shd}`);
        cell.classList.add("shaded");
      }
      renderBlocks(tc, cell, ctx);
      if (!cell.firstChild) cell.append(h("br"));
      row.append(cell);
      if (vm) pending.set(col, cell);
      else pending.delete(col);
      col += span;
    }
    table.append(row);
  }
  return h("div", { class: "table-wrap" }, table);
}

function renderBlocks(container: Element, out: HTMLElement, ctx: Ctx) {
  const lists = new ListBuilder(out, ctx);
  const walk = (parent: Element) => {
    for (let c = parent.firstElementChild; c; c = c.nextElementSibling) {
      switch (c.localName) {
        case "p":
          renderParagraph(c, ctx, lists, out);
          break;
        case "tbl":
          lists.reset();
          out.append(renderTable(c, ctx));
          break;
        case "sdt":
          walk(kid(c, "sdtContent") ?? c);
          break;
        case "sdtContent":
        case "ins":
        case "customXml":
          walk(c);
          break;
        default:
          break;
      }
    }
  };
  walk(container);
}

export async function parseDocx(data: ArrayBuffer): Promise<FlowDoc> {
  const zip = await JSZip.loadAsync(data);
  const docXml = await zipText(zip, "word/document.xml");
  if (!docXml) throw new Error("Document Word invalide (document.xml introuvable)");
  const urls: string[] = [];
  const rels = parseRels(await zipText(zip, "word/_rels/document.xml.rels"));
  const ctx: Ctx = {
    rels,
    media: new Map(),
    styles: parseStyles(await zipText(zip, "word/styles.xml")),
    abstractOf: new Map(),
    levels: new Map(),
    counters: new Map(),
    footnotes: new Map(),
    usedNotes: [],
  };
  parseNumbering(await zipText(zip, "word/numbering.xml"), ctx);
  for (const rel of rels.values()) {
    if (rel.type === "image" && !rel.external) {
      const path = resolvePath("word", rel.target);
      const url = await zipImageUrl(zip, path, urls);
      if (url) ctx.media.set(rel.target, url);
    }
  }
  for (const part of ["word/footnotes.xml", "word/endnotes.xml"]) {
    const xml = await zipText(zip, part);
    if (!xml) continue;
    for (const f of descendants(parseXml(xml), part.includes("foot") ? "footnote" : "endnote")) {
      const id = f.getAttribute("w:id");
      if (id && Number(id) > 0 && !f.getAttribute("w:type")) ctx.footnotes.set(id, f);
    }
  }
  await yieldToUi();
  const doc = parseXml(docXml);
  const body = descendants(doc, "body")[0];
  if (!body) throw new Error("Document Word vide");
  const root = h("article", { class: "doc docx" });
  renderBlocks(body, root, ctx);
  if (ctx.usedNotes.length) {
    const sec = h("section", { class: "footnotes" }, h("hr"));
    const ol = h("ol");
    for (const id of ctx.usedNotes) {
      const li = h("li", { id: `fn_${id}` });
      renderBlocks(ctx.footnotes.get(id)!, li, ctx);
      li.append(h("a", { class: "fnback", "data-goto": `fnref_${id}` }, " ↩"));
      ol.append(li);
    }
    sec.append(ol);
    root.append(sec);
  }
  if (!root.textContent?.trim() && !root.querySelector("img")) throw new Error("Ce document Word est vide");
  return { kind: "flow", root, dispose: () => urls.forEach((u) => URL.revokeObjectURL(u)) };
}
