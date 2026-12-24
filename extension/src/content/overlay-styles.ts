export const OVERLAY_CSS = `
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

.ks-pk-list {
  display: grid;
  gap: 4px;
  max-height: 220px;
  overflow-y: auto;
}
`;

export class ShadowSurface {
  #attribute: string;
  #host: HTMLDivElement | undefined;
  #shadow: ShadowRoot | undefined;

  constructor(attribute: string) {
    this.#attribute = attribute;
  }

  ensure(): ShadowRoot {
    if (this.#host !== undefined && this.#shadow !== undefined && this.#host.isConnected) {
      return this.#shadow;
    }
    const host = document.createElement("div");
    host.setAttribute(this.#attribute, "");
    const shadow = host.attachShadow({ mode: "closed" });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(OVERLAY_CSS);
    shadow.adoptedStyleSheets = [sheet];
    document.documentElement.append(host);
    this.#host = host;
    this.#shadow = shadow;
    return shadow;
  }

  destroy(): void {
    this.#host?.remove();
    this.#host = undefined;
    this.#shadow = undefined;
  }
}
