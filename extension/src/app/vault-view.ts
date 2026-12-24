import { autoTypeEntry, focusHostWindow, watchAutoTypeHotkey } from "#platform/page";
import type { Entry, EntrySummary, SharedVaultInfo, VaultState } from "../shared/models.ts";
import { ask, copy } from "./api.ts";
import { brand, confirmChoice, element, iconButton, messageOf, report, tell, textButton } from "./dom.ts";
import { entryDetails } from "./entry-details.ts";
import { entryEditor } from "./entry-editor.ts";
import { indexEntries, type Order, type Scope, searchEntries, searchTerms } from "./entry-index.ts";
import { EntryList } from "./entry-list.ts";
import { groupList } from "./groups.ts";
import { icon } from "./icons.ts";
import { openSettings } from "./settings.ts";
import { openCreateSharedVault, openManageSharedVault } from "./shared-dialog.ts";
import { toolbar } from "./toolbar.ts";

type VaultViewOptions = { openFullPage: (() => Promise<void>) | undefined; refresh: () => Promise<void> };

export class VaultView {
  readonly node: HTMLElement;
  readonly #options: VaultViewOptions;
  readonly #tools: ReturnType<typeof toolbar>;
  readonly #banner = element("p", { class: "banner", role: "status", hidden: true });
  readonly #groups = element("div", { class: "groups-slot" });
  readonly #list = new EntryList({
    choose: (id) => this.#select(id),
    fill: (id) => this.#fill(id),
    sort: (order) => {
      this.#order = order;
      this.#restartList();
      this.#list.sort.querySelector("select")?.focus({ preventScroll: true });
    },
  });
  readonly #detail = element("section", { class: "detail-slot", "aria-label": "Entry" });
  readonly #stop = new AbortController();
  readonly #split = matchMedia("(width >= 720px)");
  #state: VaultState;
  #sharedVaults: SharedVaultInfo[] = [];
  #activeShared: string | undefined;
  #index = indexEntries([], []);
  #matches = new Set<string>();
  #site: string | undefined;
  #scope: Scope = { kind: "all" };
  #order: Order = "name";
  #selected: string | undefined;
  #shownVersion = "";
  #shownLists = "";
  #preview = new AbortController();
  #editor: ReturnType<typeof entryEditor> | undefined;

  constructor(options: VaultViewOptions, state: VaultState) {
    this.#options = options;
    this.#state = state;
    const lock = async (): Promise<void> => {
      if (!(await this.#canLeave())) return;
      await ask("lock");
      await options.refresh();
    };
    const { openFullPage } = options;
    this.#tools = toolbar({
      add: () => this.#edit(),
      back: () => this.#back(),
      search: () => this.#restartList(),
      sync: async () => {
        await ask("sync");
        await options.refresh();
        if (!this.#stop.signal.aborted && this.#state.sync === "idle") tell("Vault up to date");
      },
      settings: () => openSettings(this.#state, "all", options.refresh),
      lock,
      expand: openFullPage
        ? async () => {
            if (await this.#canLeave()) await openFullPage();
          }
        : undefined,
    });
    const server = new URL(state.server).host;
    const profile = element(
      "div",
      { class: "account" },
      icon("account"),
      element("div", {}, element("strong", { title: state.username }, state.username), element("small", { title: server }, server)),
      iconButton("lock", "Lock vault", lock)
    );
    const sidebar = element("aside", { class: "sidebar" }, brand(), this.#groups, profile);
    this.node = element("div", { class: "vault", "data-showing": "list" }, sidebar, this.#tools.node, this.#banner, this.#list.node, this.#detail);
    this.#split.addEventListener(
      "change",
      () => {
        this.#showList();
        this.#list.reveal(false);
      },
      { signal: this.#stop.signal }
    );
    document.addEventListener("keydown", (event) => this.#onKey(event), { signal: this.#stop.signal });
    watchAutoTypeHotkey?.((windowTitle) => {
      void this.#handleAutoTypeHotkey(windowTitle).catch(report);
    }, this.#stop.signal);
    if (!matchMedia("(pointer: coarse)").matches) queueMicrotask(() => this.#tools.search.focus());
  }

  close(): void {
    this.#stop.abort();
    this.#clearDetail();
    this.node.remove();
  }

  #canWrite(): boolean {
    if (this.#activeShared === undefined) return true;
    const shared = this.#sharedVaults.find((vault) => vault.id === this.#activeShared);
    return shared !== undefined && shared.role !== "viewer";
  }

  async refresh(state: VaultState): Promise<void> {
    this.#state = state;
    const text = state.problem === "" && state.sync === "offline" ? "Offline. Changes sync when the server is back." : state.problem;
    this.#banner.textContent = text;
    this.#banner.hidden = text === "";
    this.#banner.dataset.kind = state.sync;
    const isAborted = (): boolean => this.#stop.signal.aborted;
    const sharedVaults = await ask("sharedVaults");
    if (isAborted()) return;
    this.#sharedVaults = sharedVaults;
    if (this.#activeShared !== undefined && !sharedVaults.some((vault) => vault.id === this.#activeShared)) {
      this.#activeShared = undefined;
      this.#scope = { kind: "all" };
      this.#selected = undefined;
    }
    const [{ entries, groups }, matches] = await Promise.all([
      this.#activeShared === undefined ? ask("list") : ask("sharedList", { vaultId: this.#activeShared }),
      this.#options.openFullPage ? ask("matches") : { site: null, entries: [] },
    ]);
    if (isAborted()) return;
    const lists = JSON.stringify([this.#activeShared, sharedVaults, entries, groups, matches]);
    if (lists === this.#shownLists) return;
    this.#shownLists = lists;
    this.#index = indexEntries(entries, groups);
    this.#matches = new Set(matches.entries.map(({ id }) => id));
    this.#site = matches.site ?? undefined;
    const scope = this.#scope;
    if (
      (scope.kind === "group" && !this.#index.groupNames.has(scope.id)) ||
      (scope.kind === "tag" && !this.#index.tags.has(scope.name)) ||
      (scope.kind === "codes" && !this.#index.codes)
    )
      this.#scope = { kind: "all" };
    this.#showGroups();
    this.#showList();
  }

  async #selectVault(vaultId: string | undefined): Promise<void> {
    if (!(await this.#canLeave())) return;
    this.#editor = undefined;
    this.#activeShared = vaultId;
    this.#scope = { kind: "all" };
    this.#selected = undefined;
    this.#shownLists = "";
    this.#tools.search.value = "";
    await this.refresh(this.#state);
  }

  #showGroups(): void {
    if (this.#options.openFullPage) {
      this.#groups.replaceChildren();
      if (this.#scope.kind === "tag") {
        const { name } = this.#scope;
        const clear = textButton("", () => this.#changeScope({ kind: "all" }), { class: "active-tag", "aria-label": `Remove filter ${name}` });
        clear.append(icon("tag"), element("span", { class: "group-name" }, name), icon("remove"));
        this.#groups.append(clear);
      }
      return;
    }
    const shouldRefocus = this.#groups.contains(document.activeElement);
    this.#groups.replaceChildren(
      groupList({
        index: this.#index,
        selected: this.#scope,
        select: (next) => this.#changeScope(next),
        changed: this.#options.refresh,
        sharedVaults: this.#sharedVaults,
        activeShared: this.#activeShared,
        canWrite: this.#canWrite(),
        selectVault: (vaultId) => this.#selectVault(vaultId),
        createShared: () =>
          openCreateSharedVault(async (vaultId) => {
            this.#activeShared = vaultId;
            this.#shownLists = "";
            await this.#options.refresh();
          }),
        manageShared: (vault) =>
          openManageSharedVault(vault, this.#state.username, async () => {
            this.#shownLists = "";
            await this.#options.refresh();
          }),
      })
    );
    if (shouldRefocus) {
      const picker = this.#groups.querySelector("select");
      if (picker?.checkVisibility()) picker.focus();
      else this.#groups.querySelector<HTMLButtonElement>(".group[aria-current]")?.focus({ preventScroll: true });
    }
  }

  async #changeScope(next: Scope): Promise<void> {
    if (!(await this.#canLeave())) {
      this.#showGroups();
      return;
    }
    this.#editor = undefined;
    this.#scope = next;
    this.#tools.search.value = "";
    this.#showGroups();
    this.#restartList();
    if (!this.#split.matches && !this.#groups.contains(document.activeElement) && !matchMedia("(pointer: coarse)").matches) this.#tools.search.focus();
  }

  #restartList(): void {
    if (!this.#editor) this.#selected = undefined;
    this.#list.reset();
    this.#showList();
  }

  #visible(words = searchTerms(this.#tools.search.value)): EntrySummary[] {
    return searchEntries(this.#index, this.#scope, words, this.#order);
  }

  #showList(): void {
    const words = searchTerms(this.#tools.search.value);
    const visible = this.#visible(words);
    const isSearching = words.length !== 0;
    const isEmpty = this.#index.entries.length === 0;
    this.#tools.results.value = isSearching ? (visible.length === 1 ? "1 match" : `${visible.length.toLocaleString()} matches`) : "";
    this.#tools.add.hidden = isEmpty || !this.#canWrite();
    this.#tools.search.disabled = isEmpty;
    this.node.dataset.empty = String(isEmpty);
    if (!this.#editor && !visible.some(({ id }) => id === this.#selected)) {
      this.#selected = this.#split.matches ? visible[0]?.id : undefined;
    }
    if (visible.length > 0) {
      this.#list.show({
        entries: visible,
        words,
        isCodes: this.#scope.kind === "codes",
        selected: this.#selected,
        matches: this.#matches,
        site: this.#site,
        isSplit: this.#split.matches,
      });
      if (!this.#split.matches && !this.#options.openFullPage) this.#groups.querySelector(".compact-groups")?.append(this.#list.sort);
    } else {
      this.#showEmpty(isSearching, isEmpty);
    }
    this.#refreshDetail().catch(report);
  }

  #showEmpty(isSearching: boolean, isEmpty: boolean): void {
    const title = isSearching ? "No matches." : isEmpty ? "No entries yet." : "This group is empty.";
    const empty = element("div", { class: "welcome" }, icon(isSearching ? "search" : isEmpty ? "password" : "folderOpen"), element("h2", {}, title));
    if (isSearching) {
      empty.append(textButton("Clear search", () => this.#clearSearch(), { class: "quiet" }));
    } else if (this.#canWrite()) {
      const add = textButton("Add an entry", () => this.#edit(), { class: "primary" });
      add.prepend(icon("plus"));
      empty.append(add);
      if (isEmpty && this.#activeShared === undefined)
        empty.append(textButton("Import from KeePass", () => openSettings(this.#state, "import", this.#options.refresh), { class: "quiet" }));
    }
    this.#list.empty(empty);
  }

  async #select(id: string): Promise<void> {
    if (!(await this.#canLeave()) || !this.#index.byId.has(id)) return;
    this.#editor = undefined;
    this.#selected = id;
    this.#list.select(id);
    await this.#refreshDetail();
  }

  #clearDetail(): void {
    this.#preview.abort();
    this.#shownVersion = "";
    this.#detail.removeAttribute("aria-busy");
    this.#detail.replaceChildren();
  }

  async #refreshDetail(): Promise<void> {
    if (this.#editor) return;
    const id = this.#selected;
    const summary = id === undefined ? undefined : this.#index.byId.get(id);
    if (id === undefined || summary === undefined) {
      this.#clearDetail();
      this.node.dataset.showing = "list";
      return;
    }
    const group = summary.group === null ? undefined : this.#index.groupNames.get(summary.group);
    const canFill = this.#matches.has(id);
    const version = JSON.stringify([id, summary.modifiedAtMs, group, canFill]);
    if (version === this.#shownVersion) return;
    this.#clearDetail();
    this.#shownVersion = version;
    this.#preview = new AbortController();
    const { signal } = this.#preview;
    this.node.dataset.showing = "detail";
    this.#detail.setAttribute("aria-busy", "true");
    try {
      const vaultId = this.#activeShared;
      const entry = vaultId === undefined ? await ask("entry", { id }) : await ask("sharedEntry", { vaultId, id });
      if (signal.aborted) return;
      const canAutoType = autoTypeEntry !== undefined && (entry.data.username !== "" || entry.data.password !== "" || entry.data.otp !== "");
      this.#detail.replaceChildren(
        entryDetails(id, entry, {
          signal,
          group,
          vaultId,
          edit: this.#canWrite() ? () => this.#edit({ id, entry }) : undefined,
          changed: this.#options.refresh,
          tag: (name) => this.#changeScope({ kind: "tag", name }),
          fill: canFill ? () => this.#fill(id) : undefined,
          autoType: canAutoType ? () => this.#autoType(entry) : undefined,
        })
      );
      this.#detail.scrollTop = 0;
      if (!this.#split.matches) this.#tools.back.focus({ preventScroll: true });
    } catch (error) {
      if (signal.aborted) return;
      this.#shownVersion = "";
      this.#detail.replaceChildren(
        element("p", { class: "problem", role: "alert" }, messageOf(error)),
        textButton("Try again", () => this.#refreshDetail())
      );
    } finally {
      if (!signal.aborted) this.#detail.removeAttribute("aria-busy");
    }
  }

  async #fill(id: string): Promise<void> {
    await ask("fill", { id });
    window.close();
  }

  async #autoType(entry: Entry): Promise<void> {
    if (autoTypeEntry === undefined) return;
    let code = "";
    if (entry.data.otp !== "") {
      try {
        code = (await ask("code", { setup: entry.data.otp })).code;
      } catch (error) {
        console.warn("couldn't compute one-time code for auto-type", error);
      }
    }
    const customSequence = entry.data.custom.find((item) => item.name.trim().toLowerCase() === "auto-type")?.value;
    await autoTypeEntry({
      username: entry.data.username,
      password: entry.data.password,
      code,
      ...(customSequence === undefined ? {} : { sequence: customSequence }),
    });
    tell("Typed into the previous window");
  }

  async #handleAutoTypeHotkey(windowTitle: string): Promise<void> {
    const target = windowTitle.trim().toLowerCase();
    if (target === "") return;
    const matches = this.#index.entries.filter((item) => {
      const title = item.title.trim().toLowerCase();
      if (title.length >= 2 && target.includes(title)) return true;
      return item.urls.some((raw) => {
        const normalized = raw.includes("://") ? raw : `https://${raw}`;
        if (!URL.canParse(normalized)) return false;
        const host = new URL(normalized).hostname.replace(/^www\./, "").toLowerCase();
        return host.length >= 3 && target.includes(host);
      });
    });
    if (matches.length === 1 && matches[0] !== undefined) {
      const vaultId = this.#activeShared;
      const entry = vaultId === undefined ? await ask("entry", { id: matches[0].id }) : await ask("sharedEntry", { vaultId, id: matches[0].id });
      await this.#autoType(entry);
      return;
    }
    await focusHostWindow?.();
    tell(matches.length === 0 ? "No matching entry for that window" : "Multiple matches — pick an entry to auto-type");
  }

  async #canLeave(): Promise<boolean> {
    if (this.#editor?.isSaving()) return false;
    if (this.#editor?.hasChanges() && !(await confirmChoice("Discard changes?", "Your edits won’t be saved.", "Discard", "Keep editing"))) return false;
    return !this.#stop.signal.aborted;
  }

  async #back(): Promise<void> {
    if (!(await this.#canLeave())) return;
    if (this.#editor) {
      this.#editor = undefined;
      this.#showList();
      if (this.#selected === undefined) {
        if (this.#tools.search.disabled) this.#list.node.querySelector("button")?.focus();
        else this.#tools.search.focus();
      } else if (this.#split.matches) this.#list.reveal(true);
      return;
    }
    this.#selected = undefined;
    await this.#refreshDetail();
    this.#list.reveal(true);
    this.#list.select(undefined);
  }

  async #edit(existing?: { id: string; entry: Entry }): Promise<void> {
    if (!(await this.#canLeave())) return;
    this.#clearDetail();
    this.#editor = entryEditor({
      id: existing?.id ?? null,
      vaultId: this.#activeShared,
      entry: existing?.entry,
      group: this.#scope.kind === "group" ? this.#scope.id : null,
      tag: this.#scope.kind === "tag" ? this.#scope.name : undefined,
      site: this.#site,
      groups: this.#index.placed,
      saved: async (id) => {
        await this.#options.refresh();
        if (this.#stop.signal.aborted) return;
        this.#editor = undefined;
        this.#selected = id;
        if (!this.#visible().some((entry) => entry.id === id)) {
          this.#tools.search.value = "";
          if (!this.#visible().some((entry) => entry.id === id)) this.#scope = { kind: "all" };
          this.#showGroups();
        }
        this.#showList();
        this.#list.reveal(this.#split.matches);
      },
      cancel: () => this.#back(),
    });
    this.#detail.replaceChildren(this.#editor.node);
    this.#detail.scrollTop = 0;
    this.node.dataset.showing = "detail";
  }

  goBack(): boolean {
    if (this.#editor || (!this.#split.matches && this.#selected)) this.#back().catch(report);
    else if (this.#tools.search.value !== "") this.#clearSearch();
    else if (this.#scope.kind !== "all") this.#changeScope({ kind: "all" }).catch(report);
    else return false;
    return true;
  }

  #clearSearch(): void {
    this.#tools.search.value = "";
    this.#restartList();
    if (!matchMedia("(pointer: coarse)").matches) this.#tools.search.focus();
  }

  #onKey(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.isComposing || document.querySelector("dialog[open], :popover-open")) return;
    const { search } = this.#tools;
    const isTyping = event.target instanceof HTMLElement && event.target.matches("input, textarea, select") && event.target !== search;
    const key = event.key.toLowerCase();
    const hasModifier = event.ctrlKey || event.metaKey;
    if (key === "escape" && (this.#editor || (!this.#split.matches && this.#selected))) {
      event.preventDefault();
      this.#back().catch(report);
      return;
    }
    if (isTyping || this.#editor) return;
    if (key === "f2" && !hasModifier && !event.altKey && !event.repeat) {
      const edit = this.#detail.querySelector<HTMLButtonElement>(".edit");
      if (edit && this.#detail.checkVisibility()) {
        event.preventDefault();
        edit.click();
      }
      return;
    }
    if (key === "enter" && event.target === search && !hasModifier) {
      event.preventDefault();
      if (this.#split.matches) this.#list.reveal(true);
      else this.#list.openFirst();
      return;
    }
    if ((key === "f" && hasModifier) || (key === "/" && event.target !== search && !hasModifier)) {
      if (!search.checkVisibility() || search.disabled) return;
      event.preventDefault();
      search.select();
      return;
    }
    if (key === "escape" && search.value !== "") {
      event.preventDefault();
      this.#clearSearch();
      return;
    }
    if (this.#groups.contains(document.activeElement)) return;
    const isRow = event.target instanceof HTMLElement && event.target.matches(".row");
    const isVertical = key === "arrowdown" || key === "arrowup";
    const isHorizontal = key === "arrowleft" || key === "arrowright";
    if ((isVertical && (event.target === search || this.#list.node.contains(document.activeElement))) || (isHorizontal && isRow && this.#split.matches)) {
      event.preventDefault();
      this.#list.move(key === "arrowdown" || key === "arrowright" ? 1 : -1, this.#split.matches);
      return;
    }
    const hasSelection = window.getSelection()?.isCollapsed === false || (event.target === search && search.selectionStart !== search.selectionEnd);
    if (!hasModifier || event.shiftKey || event.altKey || event.repeat || hasSelection || this.#selected === undefined) return;
    if (key === "b" || key === "c") {
      event.preventDefault();
      this.#copyField(this.#selected, key === "b" ? "username" : "password").catch(report);
    }
  }

  async #copyField(id: string, name: "username" | "password"): Promise<void> {
    const vaultId = this.#activeShared;
    const value = vaultId === undefined ? await ask("entryField", { id, field: name }) : await ask("sharedEntryField", { vaultId, id, field: name });
    if (this.#selected === id && !this.#stop.signal.aborted && value !== "") await copy(value, name === "username" ? "Username" : "Password");
  }
}
