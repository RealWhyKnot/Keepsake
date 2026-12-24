import type { EntrySummary } from "../shared/models.ts";
import { ask, copyButton } from "./api.ts";
import { element, textButton } from "./dom.ts";
import { type Order, siteOf } from "./entry-index.ts";
import { icon } from "./icons.ts";

const PAGE_SIZE = 150;
const TONES = 8;

export const entryMark = (entry: Pick<EntrySummary, "title" | "urls">): HTMLElement => {
  const name = entry.title.trim() || siteOf(entry.urls[0]);
  const initial = /[\p{L}\p{N}]/u.exec(name)?.[0];
  const base = siteOf(entry.urls[0]) || name.toLowerCase();
  let tone = 0;
  for (const letter of base) tone = (tone * 31 + letter.charCodeAt(0)) % TONES;
  return element("span", { class: "entry-mark", "data-tone": String(tone), "aria-hidden": "true" }, initial?.toUpperCase() ?? icon("password"));
};

type ListActions = {
  choose: (id: string) => Promise<void>;
  fill: (id: string) => Promise<void>;
  sort: (order: Order) => void;
};

type ListView = {
  entries: EntrySummary[];
  words: string[];
  isCodes: boolean;
  selected: string | undefined;
  matches: ReadonlySet<string>;
  site: string | undefined;
  isSplit: boolean;
};

const orderPicker = (sort: ListActions["sort"]): HTMLElement => {
  const options = [
    ["name", "Name"],
    ["reverse", "Name Z to A"],
    ["recent", "Last changed"],
  ] as const;
  const select = element("select", { "aria-label": "Sort entries" }, ...options.map(([order, text]) => element("option", { value: order }, text)));
  select.addEventListener("change", () => {
    const option = options[select.selectedIndex];
    if (option !== undefined) sort(option[0]);
  });
  return element("label", { class: "sort" }, icon("sort"), select, icon("down"));
};

const matchingText = (value: string, words: string[]): (string | HTMLElement)[] => {
  if (!words.length) return [value];
  const lower = value.toLowerCase();
  if (lower.length !== value.length) return [value];
  const matches = words
    .map((word) => ({ start: lower.indexOf(word), length: word.length }))
    .filter(({ start }) => start >= 0)
    .sort((left, right) => left.start - right.start || right.length - left.length);
  const parts: (string | HTMLElement)[] = [];
  let position = 0;
  for (const { start, length } of matches) {
    if (start < position) continue;
    parts.push(value.slice(position, start), element("mark", {}, value.slice(start, start + length)));
    position = start + length;
  }
  parts.push(value.slice(position));
  return parts;
};

const entryRow = (entry: EntrySummary, view: ListView, actions: ListActions): HTMLLIElement => {
  const { isSplit, isCodes, words } = view;
  const canFill = view.matches.has(entry.id);
  const title = entry.title || "Untitled";
  const site = siteOf(entry.urls[0]);
  const subtitle = entry.username || site;
  const choose = textButton("", () => actions.choose(entry.id), {
    class: "row",
    "data-id": entry.id,
    role: isSplit ? "radio" : undefined,
    "aria-checked": isSplit ? "false" : undefined,
    tabindex: isSplit ? "-1" : undefined,
    title: [title, entry.username, site].filter(Boolean).join("\n"),
  });
  const label = element("span", { class: "row-text" }, element("span", { class: "row-title" }, ...matchingText(title, words)));
  if (subtitle) label.append(element("span", { class: "row-subtitle" }, ...matchingText(subtitle, words)));
  choose.append(entryMark(entry), label);
  const row = element("li", { role: isSplit ? "none" : undefined }, choose);
  if (canFill) {
    const fill = textButton("", () => actions.fill(entry.id), { class: "fill", "aria-label": `Fill ${title}` });
    fill.append(element("span", {}, "Fill"));
    row.append(fill);
  } else if (isCodes || entry.hasPassword) {
    const quick = copyButton(
      `${isCodes ? "one-time code" : "password"} for ${title}`,
      () => ask("entryField", { id: entry.id, field: isCodes ? "code" : "password" }),
      isCodes ? "timer" : "password"
    );
    quick.classList.add("quick-copy");
    if (isCodes) quick.classList.add("quick-code");
    row.append(quick);
  }
  return row;
};

export class EntryList {
  readonly node = element("div", { class: "list", "aria-label": "Entries", role: "region" });
  readonly sort: HTMLElement;
  readonly #actions: ListActions;
  #start = 0;
  #end = PAGE_SIZE;
  #extend: ((step: number) => HTMLButtonElement | undefined) | undefined;

  constructor(actions: ListActions) {
    this.#actions = actions;
    this.sort = orderPicker(actions.sort);
  }

  reset(): void {
    this.#start = 0;
    this.#end = PAGE_SIZE;
    this.node.scrollTop = 0;
  }

  empty(message: HTMLElement): void {
    this.#extend = undefined;
    this.sort.remove();
    this.node.replaceChildren(message);
  }

  select(id: string | undefined): void {
    this.node.querySelector(".row[aria-current]")?.removeAttribute("aria-current");
    const selected = id === undefined ? undefined : this.node.querySelector<HTMLButtonElement>(`[data-id="${CSS.escape(id)}"]`);
    selected?.setAttribute("aria-current", "true");
    const previous = this.node.querySelector<HTMLButtonElement>(".row[tabindex='0']");
    if (previous) {
      previous.tabIndex = -1;
      previous.setAttribute("aria-checked", "false");
    }
    const next = selected ?? this.node.querySelector<HTMLButtonElement>(".row");
    if (next?.role === "radio") {
      next.tabIndex = 0;
      next.setAttribute("aria-checked", String(next === selected));
    }
  }

  reveal(shouldFocus: boolean): void {
    const row = this.node.querySelector<HTMLButtonElement>(".row[aria-current]");
    if (shouldFocus) row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "nearest" });
  }

  openFirst(): void {
    this.node.querySelector<HTMLButtonElement>(".row")?.click();
  }

  move(step: number, shouldSelect: boolean): void {
    if (!this.node.checkVisibility()) return;
    const rows = [...this.node.querySelectorAll<HTMLButtonElement>(".row")];
    const current = rows.findIndex((row) => row.parentElement?.contains(document.activeElement));
    const next = current < 0 ? rows[0] : (rows[current + step] ?? this.#extend?.(step));
    next?.focus();
    if (shouldSelect) next?.click();
  }

  show(view: ListView): void {
    const { entries, selected, matches, site, isSplit, words } = view;
    const first = matches.size ? entries.filter((entry) => matches.has(entry.id)) : [];
    const rest = first.length ? entries.filter((entry) => !matches.has(entry.id)) : entries;
    const ordered = first.length ? [...first, ...rest] : rest;
    const position = selected === undefined ? -1 : ordered.findIndex((entry) => entry.id === selected);
    if (position >= 0 && (position < this.#start || position >= this.#end)) {
      this.#start = Math.floor(position / PAGE_SIZE) * PAGE_SIZE;
      this.#end = this.#start + PAGE_SIZE;
    } else if (this.#start >= ordered.length) this.reset();

    const total = rest.length.toLocaleString();
    const noun = rest.length === 1 ? "entry" : "entries";
    const caption = element("h2", {}, first.length ? `Other entries (${total})` : words.length ? `Search results (${total})` : `${total} ${noun}`);
    const heading = element("div", { class: "list-heading" }, caption, this.sort);
    const host = site ?? "This site";
    const siteTitle = element("h2", { class: "site-heading", title: host }, icon("site"), element("span", {}, host));
    const local = element("ul", { class: "rows" });
    const list = element("ul", { class: "rows", role: isSplit ? "radiogroup" : undefined, "aria-label": "Entries" });
    const previous = textButton("Show previous", () => this.#extend?.(-1)?.focus(), { class: "quiet more-entries", "aria-label": "Show previous entries" });
    const more = textButton("Show more", () => this.#extend?.(1)?.focus(), { class: "quiet more-entries", "aria-label": "Show more entries" });
    const render = (from: number, to: number, isBefore: boolean): HTMLButtonElement | undefined => {
      const rows = ordered.slice(from, to).map((entry) => entryRow(entry, view, this.#actions));
      const split = Math.max(first.length - from, 0);
      const insert = isBefore ? "prepend" : "append";
      local[insert](...rows.slice(0, split));
      list[insert](...rows.slice(split));
      siteTitle.hidden = local.hidden = local.childElementCount === 0;
      heading.hidden = list.hidden = list.childElementCount === 0;
      previous.hidden = this.#start === 0;
      more.hidden = this.#end >= ordered.length;
      return rows.at(isBefore ? -1 : 0)?.querySelector("button") ?? undefined;
    };
    this.#extend = (step) => {
      if (step < 0 && this.#start > 0) {
        const to = this.#start;
        this.#start = Math.max(0, to - PAGE_SIZE);
        return render(this.#start, to, true);
      }
      if (step > 0 && this.#end < ordered.length) {
        const from = this.#end;
        this.#end += PAGE_SIZE;
        return render(from, this.#end, false);
      }
      return undefined;
    };
    render(this.#start, this.#end, false);
    this.node.replaceChildren(previous, siteTitle, local, heading, list, more);
    this.select(selected);
  }
}
