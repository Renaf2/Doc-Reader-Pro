// Mise en forme des nombres / dates à la manière d'Excel (sous-ensemble courant).
let dec = ",";
let grp = " ";
let dateOrderDMY = true;
export function setNumLocale(lang: string) {
  if (lang.startsWith("fr")) {
    dec = ",";
    grp = " ";
    dateOrderDMY = true;
  } else {
    dec = ".";
    grp = ",";
    dateOrderDMY = false;
  }
}

export const BUILTIN: Record<number, string> = {
  0: "General",
  1: "0",
  2: "0.00",
  3: "#,##0",
  4: "#,##0.00",
  9: "0%",
  10: "0.00%",
  11: "0.00E+00",
  12: "# ?/?",
  13: "# ??/??",
  14: "d/m/yyyy",
  15: "d-mmm-yy",
  16: "d-mmm",
  17: "mmm-yy",
  18: "h:mm AM/PM",
  19: "h:mm:ss AM/PM",
  20: "h:mm",
  21: "h:mm:ss",
  22: "d/m/yyyy h:mm",
  37: "#,##0 ;(#,##0)",
  38: "#,##0 ;[Red](#,##0)",
  39: "#,##0.00;(#,##0.00)",
  40: "#,##0.00;[Red](#,##0.00)",
  41: '_(* #,##0_);_(* (#,##0);_(* "-"_);_(@_)',
  42: '_($* #,##0_);_($* (#,##0);_($* "-"_);_(@_)',
  43: '_(* #,##0.00_);_(* (#,##0.00);_(* "-"??_);_(@_)',
  44: '_($* #,##0.00_);_($* (#,##0.00);_($* "-"??_);_(@_)',
  45: "mm:ss",
  46: "[h]:mm:ss",
  47: "mm:ss.0",
  48: "##0.0E+0",
  49: "@",
};

const MONTHS_FR = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
const MONTHS_EN = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS_FR = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
const DAYS_EN = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function names() {
  return dec === "," ? { m: MONTHS_FR, d: DAYS_FR } : { m: MONTHS_EN, d: DAYS_EN };
}

function stripQuoted(fmt: string): string {
  return fmt.replace(/"[^"]*"/g, "").replace(/\\./g, "").replace(/\[[^\]]*\]/g, (m) => (/^\[(h+|m+|s+)\]$/i.test(m) ? "h" : ""));
}

export function isDateFormat(fmt: string): boolean {
  if (!fmt || fmt === "General") return false;
  const first = fmt.split(";")[0];
  const s = stripQuoted(first).replace(/_.|\*./g, "");
  return /[dmyhs]/i.test(s) && !/^[#0?,.%E+\-\s()$€£]*$/.test(s);
}

export function serialToDate(serial: number, date1904: boolean): Date {
  let days = serial;
  if (date1904) days += 1462;
  else if (days < 61) days += 1; // bug du 29/02/1900
  const ms = Math.round((days - 25569) * 86400000);
  return new Date(ms);
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

function formatDate(serial: number, fmt: string, date1904: boolean): string {
  const d = serialToDate(serial, date1904);
  if (isNaN(d.getTime())) return String(serial);
  const { m: MON, d: DAY } = names();
  let section = fmt.split(";")[0];
  if (fmt === "d/m/yyyy" || fmt === "d/m/yyyy h:mm") {
    if (!dateOrderDMY) section = fmt.replace("d/m", "m/d");
  }
  const hasAmPm = /AM\/PM|A\/P/i.test(section);
  const elapsed = /\[h+\]/i.test(section);
  let out = "";
  const tokens: { t: string; lit?: boolean }[] = [];
  for (let i = 0; i < section.length; ) {
    const ch = section[i];
    if (ch === '"') {
      const j = section.indexOf('"', i + 1);
      tokens.push({ t: section.slice(i + 1, j < 0 ? undefined : j), lit: true });
      i = j < 0 ? section.length : j + 1;
    } else if (ch === "\\") {
      tokens.push({ t: section[i + 1] ?? "", lit: true });
      i += 2;
    } else if (ch === "_" || ch === "*") {
      i += 2;
    } else if (ch === "[") {
      const j = section.indexOf("]", i);
      const inner = section.slice(i + 1, j < 0 ? undefined : j);
      if (/^h+$/i.test(inner)) tokens.push({ t: "[h]" });
      i = j < 0 ? section.length : j + 1;
    } else if (/[a-zA-Z]/.test(ch)) {
      if (/^AM\/PM/i.test(section.slice(i))) {
        tokens.push({ t: "AMPM" });
        i += 5;
        continue;
      }
      if (/^A\/P/i.test(section.slice(i))) {
        tokens.push({ t: "AP" });
        i += 3;
        continue;
      }
      let j = i;
      while (j < section.length && section[j].toLowerCase() === ch.toLowerCase()) j++;
      tokens.push({ t: section.slice(i, j) });
      i = j;
    } else {
      tokens.push({ t: ch, lit: true });
      i++;
    }
  }
  const H = d.getUTCHours();
  const totalHours = Math.floor(serial * 24);
  for (let k = 0; k < tokens.length; k++) {
    const { t, lit } = tokens[k];
    if (lit) {
      out += t;
      continue;
    }
    const low = t.toLowerCase();
    if (t === "[h]") out += String(totalHours);
    else if (t === "AMPM") out += H >= 12 ? "PM" : "AM";
    else if (t === "AP") out += H >= 12 ? "P" : "A";
    else if (low[0] === "y") out += low.length <= 2 ? pad(d.getUTCFullYear() % 100) : String(d.getUTCFullYear());
    else if (low[0] === "d") {
      if (low.length === 1) out += d.getUTCDate();
      else if (low.length === 2) out += pad(d.getUTCDate());
      else if (low.length === 3) out += DAY[d.getUTCDay()].slice(0, 3) + (dec === "," ? "." : "");
      else out += DAY[d.getUTCDay()];
    } else if (low[0] === "h") {
      const hh = hasAmPm && !elapsed ? H % 12 || 12 : H;
      out += low.length === 1 ? String(hh) : pad(hh);
    } else if (low[0] === "s") {
      out += low.length === 1 ? String(d.getUTCSeconds()) : pad(d.getUTCSeconds());
    } else if (low[0] === "m") {
      // minute si précédé d'heures ou suivi de secondes, sinon mois
      let prev = "";
      for (let p = k - 1; p >= 0; p--) if (!tokens[p].lit) { prev = tokens[p].t.toLowerCase(); break; }
      let next = "";
      for (let p = k + 1; p < tokens.length; p++) if (!tokens[p].lit) { next = tokens[p].t.toLowerCase(); break; }
      const isMinute = prev[0] === "h" || prev === "[h]" || next[0] === "s";
      if (isMinute) out += low.length === 1 ? String(d.getUTCMinutes()) : pad(d.getUTCMinutes());
      else if (low.length === 1) out += d.getUTCMonth() + 1;
      else if (low.length === 2) out += pad(d.getUTCMonth() + 1);
      else if (low.length === 3) out += MON[d.getUTCMonth()].slice(0, dec === "," ? 4 : 3) + (dec === "," && MON[d.getUTCMonth()].length > 4 ? "." : "");
      else if (low.length === 5) out += MON[d.getUTCMonth()][0];
      else out += MON[d.getUTCMonth()];
    } else out += t;
  }
  return out;
}

function groupDigits(intPart: string): string {
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, grp);
}

function generalNumber(n: number): string {
  if (!isFinite(n)) return String(n);
  if (Number.isInteger(n) && Math.abs(n) < 1e11) return String(n);
  let s = String(parseFloat(n.toPrecision(10)));
  if (/e/i.test(s)) {
    s = n.toExponential(5).replace(/\.?0+e/, "E").replace("e", "E");
  }
  return dec === "," ? s.replace(".", ",") : s;
}

export function formatNumber(n: number, fmt: string): string {
  const sections = splitSections(fmt);
  let sec = sections[0];
  let value = n;
  let negParens = false;
  if (n < 0 && sections.length > 1) {
    sec = sections[1];
    value = -n;
    negParens = true;
  } else if (n === 0 && sections.length > 2) {
    sec = sections[2];
  }
  let negSign = n < 0 && !negParens;
  if (negSign) value = -n;
  // retire couleurs/conditions
  sec = sec.replace(/\[(Red|Black|Blue|Green|Yellow|Magenta|Cyan|White|Color\d+)\]/gi, "").replace(/\[[<>=][^\]]*\]/g, "");
  sec = sec.replace(/\[\$([^\]\-]*)(-[^\]]*)?\]/g, (_m, cur: string) => `"${cur}"`);
  // tokenisation : préfixe / placeholders / suffixe
  let prefix = "";
  let suffix = "";
  let ph = "";
  let state = 0;
  for (let i = 0; i < sec.length; i++) {
    const ch = sec[i];
    let lit: string | null = null;
    if (ch === '"') {
      const j = sec.indexOf('"', i + 1);
      lit = sec.slice(i + 1, j < 0 ? undefined : j);
      i = j < 0 ? sec.length : j;
    } else if (ch === "\\") {
      lit = sec[i + 1] ?? "";
      i++;
    } else if (ch === "_") {
      lit = " ";
      i++;
    } else if (ch === "*") {
      i++;
      continue;
    } else if (/[#0?.,]/.test(ch) || ((ch === "E" || ch === "e") && /[+-]/.test(sec[i + 1] ?? "") && state === 1)) {
      if (state === 2) {
        suffix += ch;
        continue;
      }
      state = 1;
      ph += ch;
      if ((ch === "E" || ch === "e") && /[+-]/.test(sec[i + 1] ?? "")) {
        ph += sec[i + 1];
        i++;
      }
      continue;
    } else if (ch === "%") {
      lit = "%";
      value *= 100;
    } else lit = ch;
    if (lit !== null) {
      if (state === 0) prefix += lit;
      else {
        state = 2;
        suffix += lit;
      }
    }
  }
  if (!ph) return (negSign ? "-" : "") + prefix + suffix || generalNumber(n);
  const expMatch = /E[+-](0+)/i.exec(ph);
  let body: string;
  const mantissaPh = expMatch ? ph.slice(0, expMatch.index) : ph;
  const dot = mantissaPh.indexOf(".");
  const decimals = dot < 0 ? 0 : mantissaPh.slice(dot + 1).replace(/[^0#?]/g, "").length;
  const thousands = /[0#?],[0#?]/.test(mantissaPh) || /,$/.test(mantissaPh.split(".")[0]);
  const trailingCommas = (mantissaPh.split(".")[0].match(/,+$/) ?? [""])[0].length;
  if (trailingCommas && !/[0#?],[0#?]/.test(mantissaPh.split(".")[0])) value /= Math.pow(1000, trailingCommas);
  if (expMatch) {
    const e = value === 0 ? 0 : Math.floor(Math.log10(value));
    const mant = value / Math.pow(10, e);
    const ms = mant.toFixed(decimals).replace(".", dec);
    body = `${ms}E${e < 0 ? "-" : "+"}${pad(Math.abs(e), expMatch[1].length)}`;
  } else {
    let fixed = value.toFixed(decimals);
    let [ip, fp = ""] = fixed.split(".");
    const minInt = (mantissaPh.split(".")[0].match(/0/g) ?? []).length;
    ip = ip.padStart(minInt, "0");
    if (minInt === 0 && ip === "0" && decimals > 0) ip = "";
    if (thousands) ip = groupDigits(ip);
    // supprime les zéros inutiles pour les # décimaux
    const optional = (mantissaPh.split(".")[1] ?? "").replace(/[^0#?]/g, "");
    let keep = fp.length;
    while (keep > 0 && optional[keep - 1] !== "0" && fp[keep - 1] === "0") keep--;
    fp = fp.slice(0, keep);
    body = ip + (fp ? dec + fp : "");
    if (body === "") body = "0";
  }
  const sign = negSign ? "-" : "";
  if (negParens && sections[1] && !/[()]/.test(sections[1])) return "-" + prefix + body + suffix;
  return sign + prefix + body + suffix;
}

function splitSections(fmt: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < fmt.length; i++) {
    const ch = fmt[i];
    if (ch === '"') q = !q;
    if (ch === ";" && !q) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

/** Formate la valeur numérique d'une cellule selon son format. */
export function formatCell(n: number, fmt: string | undefined, date1904: boolean): string {
  if (!fmt || fmt === "General") return generalNumber(n);
  if (fmt === "@") return generalNumber(n);
  if (isDateFormat(fmt)) return formatDate(n, fmt, date1904);
  try {
    return formatNumber(n, fmt);
  } catch {
    return generalNumber(n);
  }
}
