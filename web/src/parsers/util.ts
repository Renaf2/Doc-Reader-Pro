import type JSZip from "jszip";

export function parseXml(text: string): Document {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw new Error("Fichier XML invalide");
  return doc;
}

export function kids(node: Element | null | undefined, local: string): Element[] {
  const out: Element[] = [];
  if (!node) return out;
  for (let c = node.firstElementChild; c; c = c.nextElementSibling) if (c.localName === local) out.push(c);
  return out;
}

export function kid(node: Element | null | undefined, local: string): Element | null {
  if (!node) return null;
  for (let c = node.firstElementChild; c; c = c.nextElementSibling) if (c.localName === local) return c;
  return null;
}

export function descendants(node: Element | Document, local: string): Element[] {
  return Array.from(node.getElementsByTagNameNS("*", local));
}

type Attrs = Record<string, string | number | boolean | null | undefined>;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Attrs | null,
  ...children: (Node | string | null | undefined | false)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === "class") el.className = String(v);
      else el.setAttribute(k, v === true ? "" : String(v));
    }
  }
  for (const c of children) {
    if (c == null || c === false) continue;
    el.append(typeof c === "string" ? document.createTextNode(c) : c);
  }
  return el;
}

export type Rel = { target: string; type: string; external: boolean };

export function parseRels(xml: string | null): Map<string, Rel> {
  const map = new Map<string, Rel>();
  if (!xml) return map;
  const doc = parseXml(xml);
  for (const r of descendants(doc, "Relationship")) {
    map.set(r.getAttribute("Id") ?? "", {
      target: r.getAttribute("Target") ?? "",
      type: (r.getAttribute("Type") ?? "").split("/").pop() ?? "",
      external: r.getAttribute("TargetMode") === "External",
    });
  }
  return map;
}

/** Résout un chemin relatif d'un fichier de relations (ex. ../media/a.png depuis word/). */
export function resolvePath(baseDir: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = baseDir.split("/").filter(Boolean);
  for (const seg of target.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg && seg !== ".") parts.push(seg);
  }
  return parts.join("/");
}

export async function zipText(zip: JSZip, path: string): Promise<string | null> {
  const f = zip.file(path);
  return f ? f.async("string") : null;
}

const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  bmp: "image/bmp",
  svg: "image/svg+xml",
  webp: "image/webp",
  tif: "image/tiff",
  tiff: "image/tiff",
};

/** Charge une image du zip en URL blob (null si format non affichable : emf, wmf…). */
export async function zipImageUrl(zip: JSZip, path: string, urls: string[]): Promise<string | null> {
  const f = zip.file(path);
  if (!f) return null;
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  const type = IMAGE_MIME[ext];
  if (!type) return null;
  const bytes = await f.async("uint8array");
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
  urls.push(url);
  return url;
}

export function yieldToUi(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
export function decodeEntities(s: string): string {
  if (s.indexOf("&") === -1) return s;
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try {
        return String.fromCodePoint(code);
      } catch {
        return "";
      }
    }
    return ENT[e] ?? m;
  });
}

export function decodeText(buf: ArrayBuffer | Uint8Array): { text: string; encoding: string } {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe)
    return { text: new TextDecoder("utf-16le").decode(bytes.subarray(2)), encoding: "utf-16le" };
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff)
    return { text: new TextDecoder("utf-16be").decode(bytes.subarray(2)), encoding: "utf-16be" };
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), encoding: "utf-8" };
  } catch {
    return { text: new TextDecoder("windows-1252").decode(bytes), encoding: "windows-1252" };
  }
}

export function colName(index: number): string {
  let n = index + 1;
  let s = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function colIndex(ref: string): number {
  let n = 0;
  for (let i = 0; i < ref.length; i++) {
    const c = ref.charCodeAt(i);
    if (c >= 65 && c <= 90) n = n * 26 + (c - 64);
    else if (c >= 97 && c <= 122) n = n * 26 + (c - 96);
    else break;
  }
  return n - 1;
}
