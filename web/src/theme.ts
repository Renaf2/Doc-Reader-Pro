import { getSettings, onSettings } from "./store";
import { resolveLang, setLang } from "./i18n";
import { setNumLocale } from "./parsers";
import { isAndroid, setSystemBars } from "./host";

const mq = window.matchMedia?.("(prefers-color-scheme: dark)");

export function effectiveTheme(): "light" | "sepia" | "dark" | "black" {
  const s = getSettings().theme;
  if (s === "auto") return mq?.matches ? "dark" : "light";
  return s;
}

export function applyTheme() {
  const th = effectiveTheme();
  document.documentElement.dataset.theme = th;
  const bg = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", bg || "#f6f4ee");
  setSystemBars(bg || "#f6f4ee", th === "dark" || th === "black");
  const lang = resolveLang(getSettings().lang);
  setLang(lang);
  setNumLocale(lang);
  document.documentElement.classList.toggle("android", isAndroid);
}

export function initTheme() {
  applyTheme();
  mq?.addEventListener?.("change", applyTheme);
  onSettings(applyTheme);
}
