import { h, icon, type IconName } from "./dom";
import { t } from "../i18n";

const stack: { close: () => void }[] = [];

/** Ferme le dernier panneau ouvert ; renvoie true s'il y en avait un (utilisé par le bouton retour Android). */
export function closeTopSheet(): boolean {
  const top = stack[stack.length - 1];
  if (!top) return false;
  top.close();
  return true;
}
export const hasSheet = () => stack.length > 0;

export type SheetHandle = { close: () => void; el: HTMLElement; body: HTMLElement };

export function openSheet(opts: { title?: string; body: HTMLElement | HTMLElement[]; tall?: boolean; onClose?: () => void; className?: string }): SheetHandle {
  const prevFocus = document.activeElement as HTMLElement | null;
  const body = h("div", { class: "sheet-body" });
  for (const b of Array.isArray(opts.body) ? opts.body : [opts.body]) body.append(b);
  const sheet = h(
    "div",
    { class: `sheet ${opts.tall ? "tall" : ""} ${opts.className ?? ""}`, role: "dialog", "aria-modal": "true", "aria-label": opts.title ?? "" },
    h("div", { class: "sheet-grip", "aria-hidden": "true" }),
    opts.title
      ? h("div", { class: "sheet-head" }, h("h2", { text: opts.title }), h("button", { type: "button", class: "ib", "aria-label": t("close"), onclick: () => handle.close() }, icon("x")))
      : null,
    body,
  );
  const scrim = h("div", { class: "scrim", onclick: () => handle.close() });
  const root = h("div", { class: "sheet-root" }, scrim, sheet);
  document.body.append(root);
  requestAnimationFrame(() => root.classList.add("in"));
  let closed = false;
  const entry = { close: () => handle.close() };
  stack.push(entry);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && stack[stack.length - 1] === entry) {
      e.preventDefault();
      handle.close();
    }
  };
  document.addEventListener("keydown", onKey);
  const handle: SheetHandle = {
    el: root,
    body,
    close() {
      if (closed) return;
      closed = true;
      const i = stack.indexOf(entry);
      if (i >= 0) stack.splice(i, 1);
      document.removeEventListener("keydown", onKey);
      root.classList.remove("in");
      setTimeout(() => root.remove(), 220);
      opts.onClose?.();
      prevFocus?.focus?.({ preventScroll: true });
    },
  };
  return handle;
}

export type MenuItem = { label: string; icon?: IconName; danger?: boolean; onSelect: () => void; checked?: boolean };

export function openMenu(title: string | undefined, items: MenuItem[]): SheetHandle {
  const list = h("div", { class: "menu" });
  const handle = openSheet({ title, body: list, className: "menu-sheet" });
  for (const it of items) {
    list.append(
      h(
        "button",
        {
          type: "button",
          class: `menu-item ${it.danger ? "danger" : ""}`,
          onclick: () => {
            handle.close();
            setTimeout(it.onSelect, 120);
          },
        },
        it.icon ? icon(it.icon, 20) : h("span", { class: "menu-gap" }),
        h("span", { class: "grow", text: it.label }),
        it.checked ? icon("check", 18) : null,
      ),
    );
  }
  return handle;
}

export function confirmDialog(o: { title: string; text?: string; confirm: string; danger?: boolean }): Promise<boolean> {
  return new Promise((resolve) => {
    let result = false;
    const body = h(
      "div",
      { class: "dialog" },
      o.text ? h("p", { class: "dialog-text", text: o.text }) : null,
      h(
        "div",
        { class: "dialog-actions" },
        h("button", { type: "button", class: "btn ghost", onclick: () => handle.close(), text: t("cancel") }),
        h(
          "button",
          {
            type: "button",
            class: `btn ${o.danger ? "danger" : "primary"}`,
            onclick: () => {
              result = true;
              handle.close();
            },
            text: o.confirm,
          },
        ),
      ),
    );
    const handle = openSheet({ title: o.title, body, onClose: () => resolve(result) });
  });
}

export function promptDialog(o: { title: string; value: string; confirm: string }): Promise<string | null> {
  return new Promise((resolve) => {
    let result: string | null = null;
    const input = h("input", { type: "text", class: "field", value: o.value, "aria-label": o.title, autocomplete: "off", spellcheck: "false" });
    const submit = () => {
      result = input.value.trim() || null;
      handle.close();
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") submit();
    });
    const body = h(
      "div",
      { class: "dialog" },
      input,
      h("div", { class: "dialog-actions" }, h("button", { type: "button", class: "btn ghost", onclick: () => handle.close(), text: t("cancel") }), h("button", { type: "button", class: "btn primary", onclick: submit, text: o.confirm })),
    );
    const handle = openSheet({ title: o.title, body, onClose: () => resolve(result) });
    setTimeout(() => {
      input.focus();
      const dot = o.value.lastIndexOf(".");
      input.setSelectionRange(0, dot > 0 ? dot : o.value.length);
    }, 260);
  });
}

let toastTimer: number | undefined;
export function toast(message: string, action?: { label: string; run: () => void }, ms = 3500) {
  document.querySelector(".toast")?.remove();
  const el = h("div", { class: "toast", role: "status" }, h("span", { text: message }), action ? h("button", { type: "button", class: "toast-action", text: action.label, onclick: () => { action.run(); el.remove(); } }) : null);
  document.body.append(el);
  requestAnimationFrame(() => el.classList.add("in"));
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el.classList.remove("in");
    setTimeout(() => el.remove(), 250);
  }, ms);
}
