import JSZip from "jszip";
import type { FlowDoc } from "./types";
import { descendants, h, kid, kids, parseRels, parseXml, resolvePath, yieldToUi, zipImageUrl, zipText, type Rel } from "./util";

type Ctx = { zip: JSZip; rels: Map<string, Rel>; dir: string; urls: string[]; media: Map<string, string> };

function paraText(p: Element): string {
  let s = "";
  for (const n of Array.from(p.children)) {
    if (n.localName === "r" || n.localName === "fld") s += kid(n, "t")?.textContent ?? "";
    else if (n.localName === "br") s += "\n";
  }
  return s;
}

function renderParas(txBody: Element, asList: boolean, out: HTMLElement) {
  let list: HTMLElement | null = null;
  for (const p of kids(txBody, "p")) {
    const text = paraText(p);
    const ppr = kid(p, "pPr");
    const lvl = parseInt(ppr?.getAttribute("lvl") ?? "0", 10);
    const noBullet = !!kid(ppr, "buNone");
    if (!text.trim()) continue;
    if (asList && !noBullet) {
      if (!list) {
        list = h("ul");
        out.append(list);
      }
      const li = h("li", { style: lvl ? `margin-left:${lvl * 1.2}em` : null });
      for (const line of text.split("\n")) {
        if (li.firstChild) li.append(h("br"));
        li.append(line);
      }
      list.append(li);
    } else {
      list = null;
      out.append(h("p", null, ...text.split("\n").flatMap((l, i) => (i ? [h("br"), l] : [l]))));
    }
  }
}

async function renderShapes(tree: Element, out: HTMLElement, ctx: Ctx, slide: { title: string }) {
  for (const sp of Array.from(tree.children)) {
    const name = sp.localName;
    if (name === "sp") {
      const ph = kid(kid(kid(sp, "nvSpPr"), "nvPr"), "ph");
      const type = ph?.getAttribute("type") ?? "";
      const tx = kid(sp, "txBody");
      if (!tx) continue;
      if (type === "title" || type === "ctrTitle") {
        const t = kids(tx, "p").map(paraText).join(" ").trim();
        if (t) {
          if (!slide.title) slide.title = t;
          out.append(h("h2", null, t));
        }
      } else if (type === "sldNum" || type === "dt" || type === "ftr") continue;
      else if (type === "subTitle") renderParas(tx, false, out);
      else renderParas(tx, type === "body" || type === "" || !!ph, out);
    } else if (name === "pic") {
      const blip = descendants(sp, "blip")[0];
      const rid = blip?.getAttribute("r:embed");
      const rel = rid ? ctx.rels.get(rid) : undefined;
      if (rel) {
        const path = resolvePath(ctx.dir, rel.target);
        let url = ctx.media.get(path);
        if (!url) {
          url = (await zipImageUrl(ctx.zip, path, ctx.urls)) ?? undefined;
          if (url) ctx.media.set(path, url);
        }
        if (url) out.append(h("img", { src: url, alt: kid(kid(sp, "nvPicPr"), "cNvPr")?.getAttribute("descr") ?? "", loading: "lazy" }));
      }
    } else if (name === "graphicFrame") {
      const tbl = descendants(sp, "tbl")[0];
      if (tbl) {
        const table = h("table", { class: "wtable" });
        kids(tbl, "tr").forEach((tr, ri) => {
          const row = h("tr");
          for (const tc of kids(tr, "tc")) {
            const cell = h(ri === 0 ? "th" : "td");
            const tx = kid(tc, "txBody");
            if (tx) cell.textContent = kids(tx, "p").map(paraText).join("\n");
            const span = parseInt(tc.getAttribute("gridSpan") ?? "1", 10);
            if (span > 1) cell.colSpan = span;
            if (tc.getAttribute("hMerge") === "1" || tc.getAttribute("vMerge") === "1") continue;
            row.append(cell);
          }
          table.append(row);
        });
        out.append(h("div", { class: "table-wrap" }, table));
      }
    } else if (name === "grpSp") await renderShapes(sp, out, ctx, slide);
  }
}

export async function parsePptx(data: ArrayBuffer): Promise<FlowDoc> {
  const zip = await JSZip.loadAsync(data);
  const presXml = await zipText(zip, "ppt/presentation.xml");
  if (!presXml) throw new Error("Présentation PowerPoint invalide");
  const presRels = parseRels(await zipText(zip, "ppt/_rels/presentation.xml.rels"));
  const ids = descendants(parseXml(presXml), "sldId").map((s) => s.getAttribute("r:id") ?? "");
  const urls: string[] = [];
  const root = h("article", { class: "doc pptx" });
  let n = 0;
  for (const id of ids) {
    const rel = presRels.get(id);
    if (!rel) continue;
    const path = resolvePath("ppt", rel.target);
    const xml = await zipText(zip, path);
    if (!xml) continue;
    n++;
    const dir = path.split("/").slice(0, -1).join("/");
    const file = path.split("/").pop()!;
    const rels = parseRels(await zipText(zip, `${dir}/_rels/${file}.rels`));
    const ctx: Ctx = { zip, rels, dir, urls, media: new Map() };
    const body = h("div", { class: "slide-body" });
    const info = { title: "" };
    const tree = descendants(parseXml(xml), "spTree")[0];
    if (tree) await renderShapes(tree, body, ctx, info);
    let notes = "";
    const nrel = [...rels.values()].find((r) => r.type === "notesSlide");
    if (nrel) {
      const nx = await zipText(zip, resolvePath(dir, nrel.target));
      if (nx) {
        const ntree = descendants(parseXml(nx), "sp");
        for (const sp of ntree) {
          const ph = kid(kid(kid(sp, "nvSpPr"), "nvPr"), "ph");
          if (ph?.getAttribute("type") === "body") notes += kids(kid(sp, "txBody"), "p").map(paraText).join("\n").trim();
        }
      }
    }
    const sec = h("section", { class: "slide", "data-title": info.title || `Diapositive ${n}` }, h("div", { class: "slide-num" }, `${n}`), body);
    if (notes) sec.append(h("details", { class: "notes" }, h("summary", null, "Notes"), h("p", null, notes)));
    root.append(sec);
    if (n % 10 === 0) await yieldToUi();
  }
  if (!n) throw new Error("Cette présentation ne contient aucune diapositive");
  return { kind: "flow", root, dispose: () => urls.forEach((u) => URL.revokeObjectURL(u)) };
}
