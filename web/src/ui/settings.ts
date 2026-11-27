import { appVersion } from "../host";
import { t, formatSize } from "../i18n";
import { clearAll, getSettings, setSettings, storageUsage, type Settings } from "../store";
import { h, icon } from "./dom";
import { confirmDialog, openSheet, toast } from "./sheet";

export function themeChips(onChange?: () => void): HTMLElement {
  const items: [Settings["theme"], string][] = [
    ["auto", t("themeAuto")],
    ["light", t("themeLight")],
    ["sepia", t("themeSepia")],
    ["dark", t("themeDark")],
    ["black", t("themeBlack")],
  ];
  const wrap = h("div", { class: "chips theme-chips" });
  const render = () => {
    wrap.replaceChildren(
      ...items.map(([v, label]) =>
        h("button", { type: "button", class: `chip swatch-${v} ${getSettings().theme === v ? "on" : ""}`, "aria-pressed": String(getSettings().theme === v), onclick: () => { setSettings({ theme: v }); render(); onChange?.(); } }, h("span", { class: "dot" }), label),
      ),
    );
  };
  render();
  return wrap;
}

export function openSettings(onDone?: () => void) {
  const s = getSettings();
  const body = h("div", { class: "settings" });
  body.append(h("div", { class: "setting-label", text: t("theme") }), themeChips());

  body.append(
    h("div", { class: "setting-label", text: t("language") }),
    h(
      "div",
      { class: "chips" },
      ...(["auto", "fr", "en"] as const).map((v) =>
        h("button", { type: "button", class: `chip ${s.lang === v ? "on" : ""}`, onclick: () => { setSettings({ lang: v }); handle.close(); onDone?.(); }, text: v === "auto" ? t("langAuto") : v === "fr" ? "Français" : "English" }),
      ),
    ),
  );

  body.append(
    h("label", { class: "switch-row" }, h("span", { text: t("keepAwake") }), h("input", { type: "checkbox", class: "switch", ...(s.keepAwake ? { checked: "" } : {}), onchange: (e: Event) => setSettings({ keepAwake: (e.target as HTMLInputElement).checked }) })),
    h("label", { class: "switch-row" }, h("span", { text: t("pdfInvert") }), h("input", { type: "checkbox", class: "switch", ...(s.pdfInvert ? { checked: "" } : {}), onchange: (e: Event) => setSettings({ pdfInvert: (e.target as HTMLInputElement).checked }) })),
  );

  const usage = h("p", { class: "muted", text: "…" });
  void storageUsage().then((u) => (usage.textContent = t("storageUsed", { used: formatSize(u.used), n: u.count })));
  body.append(
    h("div", { class: "setting-label", text: t("storage") }),
    usage,
    h("button", { type: "button", class: "btn danger-ghost", onclick: async () => {
      if (await confirmDialog({ title: t("clearAllTitle"), text: t("clearAllText"), confirm: t("clearAll"), danger: true })) {
        await clearAll();
        toast(t("deleted"));
        handle.close();
        onDone?.();
      }
    }, text: t("clearAll") }),
    h("div", { class: "privacy" }, icon("shield", 22), h("div", null, h("strong", { text: t("privacyTitle") }), h("p", { text: t("privacyText") }))),
    h("button", { type: "button", class: "menu-item about-link", onclick: () => openAbout() }, icon("info", 20), h("span", { class: "grow", text: t("aboutTitle") }), h("span", { class: "muted small", text: `v${appVersion}` }), icon("right", 18)),
  );
  const handle = openSheet({ title: t("settings"), body, tall: true });
}

export function openAbout() {
  const row = (k: string, v: string) => h("div", { class: "kv" }, h("span", { class: "k", text: k }), h("span", { class: "v", text: v }));
  const body = h(
    "div",
    { class: "about" },
    h("div", { class: "about-hero" }, h("div", { class: "logo big", "aria-hidden": "true" }, "D"), h("h3", { text: t("appName") }), h("img", { class: "about-banner", src: "about-logo.jpg", alt: "CTK Renaf", width: "512", height: "512" }), h("p", { class: "muted", text: `${t("aboutVersion")} ${appVersion}` }), h("p", { class: "about-desc", text: t("aboutDesc") })),
    h("div", { class: "privacy" }, icon("shield", 22), h("div", null, h("strong", { text: t("privacyTitle") }), h("p", { text: t("aboutPrivacy") }))),
    h("div", { class: "setting-label", text: t("aboutFormats") }),
    h("p", { class: "about-formats", text: t("aboutFormatsList") }),
    h("div", { class: "setting-label", text: t("aboutOpenSource") }),
    row("PDF.js", "Apache-2.0 · Mozilla"),
    row("JSZip", "MIT · Stuart Knightley"),
    h("div", { class: "setting-label", text: t("aboutProject") }),
    h("p", { class: "selectable about-formats", text: "github.com/Renaf2/Doc-Reader-Pro" }),
  );
  openSheet({ title: t("aboutTitle"), body, tall: true });
}
