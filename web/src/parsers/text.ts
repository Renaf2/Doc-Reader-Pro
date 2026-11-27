import type { FlowDoc, SheetsDoc } from "./types";
import { decodeText, h } from "./util";

export function parseCsv(buf: ArrayBuffer, forcedDelim?: string): SheetsDoc {
  const { text } = decodeText(buf);
  const sample = text.slice(0, 5000);
  const delim =
    forcedDelim ??
    [",", ";", "\t", "|"]
      .map((d) => ({ d, n: (sample.match(new RegExp(d === "|" ? "\\|" : d === "\t" ? "\t" : d, "g")) ?? []).length }))
      .sort((a, b) => b.n - a.n)[0].d;
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = "";
  let q = false;
  let cols = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cur += '"';
          i++;
        } else q = false;
      } else cur += ch;
    } else if (ch === '"' && cur === "") q = true;
    else if (ch === delim) {
      row.push(cur);
      cur = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cur);
      cur = "";
      if (row.length > cols) cols = row.length;
      rows.push(row);
      row = [];
    } else cur += ch;
  }
  if (cur !== "" || row.length) {
    row.push(cur);
    if (row.length > cols) cols = row.length;
    rows.push(row);
  }
  while (rows.length && rows[rows.length - 1].every((c) => c === "")) rows.pop();
  if (!rows.length) throw new Error("Fichier vide");
  if (rows[0][0]?.charCodeAt(0) === 0xfeff) rows[0][0] = rows[0][0].slice(1);
  return { kind: "sheets", sheets: [{ name: "Données", rows, cols }] };
}

export function parseTxt(buf: ArrayBuffer, pretty?: "json"): FlowDoc {
  let { text } = decodeText(buf);
  if (pretty === "json") {
    try {
      text = JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      /* texte brut */
    }
  }
  const root = h("article", { class: "doc plain" }, h("pre", null, text));
  return { kind: "flow", root, mono: true };
}

// ---- Markdown minimal (titres, listes, code, citations, tableaux, liens, emphase) ----
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function inline(src: string): string {
  const codes: string[] = [];
  let s = esc(src).replace(/`([^`]+)`/g, (_m, c: string) => {
    codes.push(`<code>${c}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  s = s
    .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_m, alt: string) => `<span class="img-missing">[${alt || "image"}]</span>`)
    .replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, (_m, t: string, u: string) =>
      /^(https?:|mailto:|tel:)/i.test(u) ? `<a class="ext" data-href="${u}" role="link" tabindex="0">${t}</a>` : t,
    )
    .replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, (_m, a: string, b: string) => `<strong>${a ?? b}</strong>`)
    .replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=[\s).,;:!?]|$)/g, "$1<em>$2</em>")
    .replace(/(^|[\s(])_([^_\s][^_]*)_(?=[\s).,;:!?]|$)/g, "$1<em>$2</em>")
    .replace(/~~([^~]+)~~/g, "<s>$1</s>");
  return s.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => codes[+i]);
}

export function renderMarkdown(md: string): string {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    let m: RegExpExecArray | null;
    if ((m = /^```(\w*)/.exec(line))) {
      const buf: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      i++;
      out.push(`<pre class="code"><code>${esc(buf.join("\n"))}</code></pre>`);
    } else if ((m = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line))) {
      out.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`);
      i++;
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push("<hr>");
      i++;
    } else if (/^>\s?/.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ""));
      out.push(`<blockquote>${renderMarkdown(buf.join("\n"))}</blockquote>`);
    } else if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] ?? "")) {
      const cells = (l: string) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      const head = cells(line);
      i += 2;
      const body: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) body.push(cells(lines[i++]));
      out.push(
        `<div class="table-wrap"><table class="wtable"><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>${body
          .map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`)
          .join("")}</tbody></table></div>`,
      );
    } else if ((m = /^(\s*)([-*+]|\d+[.)])\s+(.*)/.exec(line))) {
      const ordered = /\d/.test(m[2]);
      const items: string[] = [];
      while (i < lines.length && (m = /^(\s*)([-*+]|\d+[.)])\s+(.*)/.exec(lines[i]))) {
        const task = /^\[([ xX])\]\s+(.*)/.exec(m[3]);
        items.push(`<li>${task ? `<input type="checkbox" disabled${task[1] !== " " ? " checked" : ""}> ${inline(task[2])}` : inline(m[3])}</li>`);
        i++;
      }
      out.push(`<${ordered ? "ol" : "ul"}>${items.join("")}</${ordered ? "ol" : "ul"}>`);
    } else if (!line.trim()) i++;
    else {
      const buf: string[] = [];
      while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|```|>|\s*([-*+]|\d+[.)])\s)/.test(lines[i])) buf.push(lines[i++]);
      if (!buf.length) buf.push(lines[i++]);
      out.push(`<p>${buf.map(inline).join("<br>")}</p>`);
    }
  }
  return out.join("\n");
}

export function parseMarkdown(buf: ArrayBuffer): FlowDoc {
  const { text } = decodeText(buf);
  const root = h("article", { class: "doc md" });
  root.innerHTML = renderMarkdown(text); // contenu entièrement échappé par esc()
  return { kind: "flow", root };
}
