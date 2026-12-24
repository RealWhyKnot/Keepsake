import type { SavePrompt, SuggestionItem } from "../shared/content-messages.ts";

const OVERLAY_CSS = `
:host {
  all: initial;
  color-scheme: light dark;
  --ks-font: "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif;
  --ks-surface: light-dark(#ffffff, #202629);
  --ks-well: light-dark(#edf1f3, #2b3337);
  --ks-line: light-dark(#d8e0e2, #384348);
  --ks-text: light-dark(#182527, #eef4f3);
  --ks-muted: light-dark(#536367, #a8b6ba);
  --ks-accent: light-dark(#176847, #85d9b2);
  --ks-on-accent: light-dark(#ffffff, #0a2e20);
  --ks-selected: light-dark(#d8eee3, #223f35);
  --ks-selected-text: light-dark(#115b3b, #9ae9c4);
  --ks-shadow: light-dark(rgb(15 34 33 / 18%), rgb(0 0 0 / 48%));
  --ks-problem: light-dark(#a52823, #ffaba1);
  position: fixed;
  inset: 0;
  z-index: 2147483647;
  pointer-events: none;
  font-family: var(--ks-font);
  font-size: 13px;
  line-height: 1.4;
  color: var(--ks-text);
}

*, *::before, *::after {
  box-sizing: border-box;
}

.ks-menu {
  position: fixed;
  pointer-events: auto;
  min-width: 240px;
  max-width: min(360px, calc(100vw - 16px));
  max-height: 260px;
  overflow-y: auto;
  background: var(--ks-surface);
  border: 1px solid var(--ks-line);
  border-radius: 10px;
  box-shadow: 0 10px 30px var(--ks-shadow);
  padding: 6px;
  display: grid;
  gap: 2px;
}

.ks-item {
  all: unset;
  box-sizing: border-box;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 2px 10px;
  width: 100%;
  padding: 8px 10px;
  border-radius: 7px;
  cursor: pointer;
  color: var(--ks-text);
}

.ks-item:hover,
.ks-item[data-active="true"] {
  background: var(--ks-selected);
  color: var(--ks-selected-text);
}

.ks-item-title {
  font-weight: 600;
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ks-item-user {
  grid-column: 1;
  font-size: 12px;
  color: var(--ks-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ks-item:hover .ks-item-user,
.ks-item[data-active="true"] .ks-item-user {
  color: inherit;
  opacity: 0.85;
}

.ks-badge {
  grid-column: 2;
  grid-row: 1 / span 2;
  padding: 2px 6px;
  border-radius: 999px;
  background: var(--ks-well);
  color: var(--ks-muted);
  font-size: 11px;
  font-weight: 600;
}

.ks-brand {
  padding: 4px 10px 2px;
  font-size: 11px;
  font-weight: 600;
  color: var(--ks-muted);
  letter-spacing: 0.02em;
}

.ks-banner {
  position: fixed;
  top: 16px;
  right: 16px;
  pointer-events: auto;
  width: min(332px, calc(100vw - 32px));
  background: var(--ks-surface);
  border: 1px solid var(--ks-line);
  border-radius: 14px;
  box-shadow: 0 14px 40px var(--ks-shadow);
  padding: 16px;
  display: grid;
  gap: 12px;
}

.ks-banner-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.ks-banner-title {
  margin: 0;
  font-size: 15px;
  font-weight: 650;
  color: var(--ks-text);
}

.ks-banner-site {
  font-size: 12px;
  color: var(--ks-muted);
  overflow-wrap: anywhere;
}

.ks-close {
  all: unset;
  width: 28px;
  height: 28px;
  border-radius: 7px;
  display: grid;
  place-items: center;
  cursor: pointer;
  color: var(--ks-muted);
  font-size: 16px;
  line-height: 1;
}

.ks-close:hover {
  background: var(--ks-well);
  color: var(--ks-text);
}

.ks-field {
  display: grid;
  gap: 4px;
}

.ks-field-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--ks-muted);
}

.ks-input {
  width: 100%;
  min-width: 0;
  height: 34px;
  padding: 0 10px;
  border: 1px solid var(--ks-line);
  border-radius: 8px;
  background: var(--ks-surface);
  color: var(--ks-text);
  font: inherit;
}

.ks-input:focus {
  outline: 2px solid var(--ks-accent);
  outline-offset: -1px;
}

.ks-actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
}

.ks-btn {
  all: unset;
  box-sizing: border-box;
  height: 34px;
  padding: 0 14px;
  border-radius: 8px;
  border: 1px solid var(--ks-line);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--ks-text);
  background: var(--ks-surface);
}

.ks-btn:hover {
  background: var(--ks-well);
}

.ks-btn:disabled {
  opacity: 0.6;
  cursor: default;
}

.ks-btn-primary {
  border-color: transparent;
  background: var(--ks-accent);
  color: var(--ks-on-accent);
}

.ks-btn-primary:hover:not(:disabled) {
  filter: brightness(1.06);
  background: var(--ks-accent);
}

.ks-note {
  margin: 0;
  font-size: 12px;
  color: var(--ks-muted);
}

.ks-problem {
  margin: 0;
  font-size: 12px;
  color: var(--ks-problem);
}
`;

export type MenuMode = { kind: "items"; items: SuggestionItem[]; onPick: (id: string) => void } | { kind: "locked"; onUnlock: () => void };

export class KeepsakeOverlay {
  #host: HTMLDivElement | undefined;
  #shadow: ShadowRoot | undefined;
  #menu: HTMLDivElement | undefined;
  #banner: HTMLDivElement | undefined;
  #anchor: HTMLElement | undefined;
  #activeIndex = -1;
  #mode: MenuMode | undefined;

  #ensureShadow(): ShadowRoot {
    if (this.#host !== undefined && this.#shadow !== undefined && this.#host.isConnected) {
      return this.#shadow;
    }
    const host = document.createElement("div");
    host.setAttribute("data-keepsake-ui", "");
    const shadow = host.attachShadow({ mode: "closed" });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(OVERLAY_CSS);
    shadow.adoptedStyleSheets = [sheet];
    document.documentElement.append(host);
    this.#host = host;
    this.#shadow = shadow;
    return shadow;
  }

  #cleanupIfEmpty(): void {
    if (this.#menu === undefined && this.#banner === undefined && this.#host !== undefined) {
      this.#host.remove();
      this.#host = undefined;
      this.#shadow = undefined;
    }
  }

  get isMenuOpen(): boolean {
    return this.#menu !== undefined;
  }

  showMenu(anchor: HTMLElement, mode: MenuMode): void {
    const shadow = this.#ensureShadow();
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
    const shadow = this.#ensureShadow();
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
