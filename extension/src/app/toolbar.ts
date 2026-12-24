import { element, iconButton, textButton } from "./dom.ts";
import { icon, type IconName } from "./icons.ts";

type Action = () => void | Promise<void>;
type ToolbarActions = {
  add: Action;
  back: Action;
  search: () => void;
  sync: Action;
  settings: Action;
  lock: Action;
  expand?: Action;
};

const menuButton = (actions: ToolbarActions): HTMLElement => {
  const menu = element("div", { id: "vault-menu", class: "menu", popover: "auto", role: "menu", "aria-label": "Vault" });
  const button = element(
    "button",
    { type: "button", class: "icon-button", id: "menu-button", title: "Menu", "aria-label": "Menu", popovertarget: menu.id },
    icon("menu")
  );
  button.setAttribute("aria-controls", menu.id);
  button.setAttribute("aria-haspopup", "menu");
  button.setAttribute("aria-expanded", "false");
  const item = (glyph: IconName, label: string, action: Action): HTMLButtonElement => {
    const choice = textButton(
      label,
      () => {
        menu.hidePopover();
        button.focus();
        return action();
      },
      { role: "menuitem", tabindex: "-1" }
    );
    choice.prepend(icon(glyph));
    return choice;
  };
  const choices = [item("refresh", "Sync now", actions.sync), item("settings", "Settings", actions.settings), item("lock", "Lock", actions.lock)];
  choices[0]?.setAttribute("autofocus", "");
  menu.addEventListener("focusin", (event) => {
    for (const choice of choices) choice.tabIndex = choice === event.target ? 0 : -1;
  });
  menu.append(...choices);
  button.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    menu.showPopover();
    choices.at(event.key === "ArrowDown" ? 0 : -1)?.focus();
  });
  menu.addEventListener("beforetoggle", (event) => {
    const isOpening = event.newState === "open";
    button.setAttribute("aria-expanded", String(isOpening));
  });
  menu.addEventListener("keydown", (event) => {
    const position = choices.findIndex((choice) => choice === document.activeElement);
    if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      menu.hidePopover();
      button.focus();
      return;
    }
    const next = new Map([
      ["Home", 0],
      ["End", -1],
      ["ArrowDown", (position + 1) % choices.length],
      ["ArrowUp", position - 1],
    ]).get(event.key);
    if (next === undefined) return;
    event.preventDefault();
    choices.at(next)?.focus();
  });
  return element("div", { class: "menu-slot" }, button, menu);
};

export const toolbar = (actions: ToolbarActions) => {
  const search = element("input", {
    type: "search",
    enterkeyhint: "search",
    autocapitalize: "none",
    placeholder: "Search entries",
    "aria-label": "Search entries",
    autocomplete: "off",
    spellcheck: "false",
    "aria-keyshortcuts": "Control+f Meta+f /",
  });
  search.addEventListener("input", actions.search);
  const results = element("output");
  const field = element("div", { class: "search" }, icon("search"), search, element("kbd", { "aria-hidden": "true" }, "/"), results);
  const add = textButton("", actions.add, { class: "primary new-entry", title: "New entry", "aria-label": "New entry" });
  add.append(icon("plus"), element("span", {}, "New entry"));
  const back = textButton("Back", actions.back, { class: "back subtle", "aria-label": "Back to the list" });
  back.prepend(icon("back"));
  const expand = actions.expand === undefined ? [] : [iconButton("expand", "Open in a tab", actions.expand)];
  const node = element("header", { class: "toolbar" }, back, field, add, ...expand, menuButton(actions));
  return { node, search, results, add, back };
};
