import type { SavePrompt, SuggestionItem } from "../shared/content-messages.ts";
import { ShadowSurface } from "./overlay-styles.ts";

export type MenuMode = { kind: "items"; items: SuggestionItem[]; onPick: (id: string) => void } | { kind: "locked"; onUnlock: () => void };

export class KeepsakeOverlay {
  #surface = new ShadowSurface("data-keepsake-ui");
  #menu: HTMLDivElement | undefined;
  #banner: HTMLDivElement | undefined;
  #anchor: HTMLElement | undefined;
  #activeIndex = -1;
  #mode: MenuMode | undefined;

  #cleanupIfEmpty(): void {
    if (this.#menu === undefined && this.#banner === undefined) this.#surface.destroy();
  }

  get isMenuOpen(): boolean {
    return this.#menu !== undefined;
  }

  showMenu(anchor: HTMLElement, mode: MenuMode): void {
    const shadow = this.#surface.ensure();
    this.#menu?.remove();
    this.#anchor = anchor;
    this.#mode = mode;
    this.#activeIndex = -1;

    const menu = document.createElement("div");
    menu.className = "ks-menu";
    menu.setAttribute("role", "listbox");

    const brand = document.createElement("div");
    brand.className = "ks-brand";
    brand.textContent = "Keepsake";
    menu.append(brand);

    if (mode.kind === "locked") {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "ks-item";
      button.setAttribute("role", "option");
      const title = document.createElement("span");
      title.className = "ks-item-title";
      title.textContent = "Unlock Keepsake";
      const sub = document.createElement("span");
      sub.className = "ks-item-user";
      sub.textContent = "Open your vault to fill logins";
      button.append(title, sub);
      button.addEventListener("mousedown", (event) => {
        event.preventDefault();
        this.hideMenu();
        mode.onUnlock();
      });
      menu.append(button);
    } else {
      for (const [index, item] of mode.items.entries()) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "ks-item";
        button.setAttribute("role", "option");
        button.dataset.index = String(index);
        const title = document.createElement("span");
        title.className = "ks-item-title";
        title.textContent = item.title;
        const user = document.createElement("span");
        user.className = "ks-item-user";
        user.textContent = item.username === "" ? "No username" : item.username;
        button.append(title, user);
        if (item.hasOtp) {
          const badge = document.createElement("span");
          badge.className = "ks-badge";
          badge.textContent = "2FA";
          button.append(badge);
        }
        button.addEventListener("mousedown", (event) => {
          event.preventDefault();
          this.hideMenu();
          mode.onPick(item.id);
        });
        menu.append(button);
      }
    }

    shadow.append(menu);
    this.#menu = menu;
    this.repositionMenu();
  }

  repositionMenu(): void {
    if (this.#menu === undefined || this.#anchor === undefined) return;
    if (!this.#anchor.isConnected) {
      this.hideMenu();
      return;
    }
    const rect = this.#anchor.getBoundingClientRect();
    const isVisible = rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < window.innerHeight;
    if (!isVisible) {
      this.hideMenu();
      return;
    }
    const width = Math.min(Math.max(rect.width, 240), Math.min(360, window.innerWidth - 16));
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const menuHeight = this.#menu.offsetHeight || 120;
    const spaceBelow = window.innerHeight - rect.bottom - 8;
    const top = spaceBelow >= menuHeight || spaceBelow >= rect.top ? rect.bottom + 4 : Math.max(8, rect.top - menuHeight - 4);
    this.#menu.style.width = `${width}px`;
    this.#menu.style.left = `${left}px`;
    this.#menu.style.top = `${top}px`;
  }

  moveSelection(delta: number): boolean {
    if (this.#menu === undefined || this.#mode === undefined) return false;
    const count = this.#mode.kind === "locked" ? 1 : this.#mode.items.length;
    if (count === 0) return false;
    this.#activeIndex = this.#activeIndex < 0 ? (delta > 0 ? 0 : count - 1) : (this.#activeIndex + delta + count) % count;
    const buttons = this.#menu.querySelectorAll<HTMLButtonElement>(".ks-item");
    for (const [index, button] of buttons.entries()) {
      button.dataset.active = index === this.#activeIndex ? "true" : "false";
    }
    return true;
  }

  chooseActive(): boolean {
    if (this.#menu === undefined || this.#mode === undefined || this.#activeIndex < 0) return false;
    const mode = this.#mode;
    const index = this.#activeIndex;
    this.hideMenu();
    if (mode.kind === "locked") {
      mode.onUnlock();
      return true;
    }
    const item = mode.items[index];
    if (item === undefined) return false;
    mode.onPick(item.id);
    return true;
  }

  hideMenu(): void {
    this.#menu?.remove();
    this.#menu = undefined;
    this.#anchor = undefined;
    this.#mode = undefined;
    this.#activeIndex = -1;
    this.#cleanupIfEmpty();
  }

  showSaveBanner(prompt: SavePrompt, onSave: (title: string, username: string) => Promise<void>, onDismiss: () => void): void {
    const shadow = this.#surface.ensure();
    this.#banner?.remove();

    const banner = document.createElement("div");
    banner.className = "ks-banner";
    banner.setAttribute("role", "dialog");
    banner.setAttribute("aria-label", prompt.action === "update" ? "Update saved password" : "Save login to Keepsake");

    const head = document.createElement("div");
    head.className = "ks-banner-head";
    const headText = document.createElement("div");
    const heading = document.createElement("h2");
    heading.className = "ks-banner-title";
    heading.textContent = prompt.action === "update" ? "Update password?" : "Save login?";
    const site = document.createElement("div");
    site.className = "ks-banner-site";
    site.textContent = prompt.hostname;
    headText.append(heading, site);

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "ks-close";
    closeBtn.setAttribute("aria-label", "Close");
    closeBtn.textContent = "×";
    head.append(headText, closeBtn);

    const makeField = (labelText: string, value: string, fieldName: string): { wrap: HTMLLabelElement; input: HTMLInputElement } => {
      const wrap = document.createElement("label");
      wrap.className = "ks-field";
      const label = document.createElement("span");
      label.className = "ks-field-label";
      label.textContent = labelText;
      const input = document.createElement("input");
      input.type = "text";
      input.className = "ks-input";
      input.name = fieldName;
      input.value = value;
      wrap.append(label, input);
      return { wrap, input };
    };

    const titleField = makeField("Title", prompt.title, "keepsake-title");
    const userField = makeField("Username", prompt.username, "keepsake-username");
    const problem = document.createElement("p");
    problem.className = "ks-problem";
    problem.hidden = true;

    const actions = document.createElement("div");
    actions.className = "ks-actions";
    const dismissBtn = document.createElement("button");
    dismissBtn.type = "button";
    dismissBtn.className = "ks-btn";
    dismissBtn.textContent = "Not now";
    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "ks-btn ks-btn-primary";
    saveBtn.textContent = prompt.action === "update" ? "Update" : "Save";
    actions.append(dismissBtn, saveBtn);

    const dismiss = (): void => {
      this.hideBanner();
      onDismiss();
    };
    closeBtn.addEventListener("click", dismiss);
    dismissBtn.addEventListener("click", dismiss);

    let isBusy = false;
    saveBtn.addEventListener("click", () => {
      if (isBusy) return;
      isBusy = true;
      saveBtn.disabled = true;
      dismissBtn.disabled = true;
      problem.hidden = true;
      onSave(titleField.input.value, userField.input.value).then(
        () => {
          banner.replaceChildren();
          const done = document.createElement("p");
          done.className = "ks-banner-title";
          done.textContent = prompt.action === "update" ? "Password updated" : "Saved to Keepsake";
          const note = document.createElement("p");
          note.className = "ks-note";
          note.textContent = prompt.hostname;
          banner.append(done, note);
          window.setTimeout(() => {
            if (this.#banner === banner) this.hideBanner();
          }, 1600);
        },
        (error: unknown) => {
          isBusy = false;
          saveBtn.disabled = false;
          dismissBtn.disabled = false;
          problem.textContent = error instanceof Error ? error.message : "Couldn't save login.";
          problem.hidden = false;
        }
      );
    });

    banner.addEventListener("keydown", (event) => {
      if (event.key === "Escape") dismiss();
    });

    banner.append(head, titleField.wrap, userField.wrap, problem, actions);
    shadow.append(banner);
    this.#banner = banner;
  }

  hideBanner(): void {
    this.#banner?.remove();
    this.#banner = undefined;
    this.#cleanupIfEmpty();
  }
}
