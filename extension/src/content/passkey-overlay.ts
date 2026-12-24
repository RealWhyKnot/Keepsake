import type { PasskeyChoice } from "../shared/content-messages.ts";
import { ShadowSurface } from "./overlay-styles.ts";

export class PasskeyOverlay {
  #surface = new ShadowSurface("data-keepsake-passkey");
  #banner: HTMLDivElement | undefined;

  hide(): void {
    this.#banner?.remove();
    this.#banner = undefined;
    this.#surface.destroy();
  }

  showCreate(options: {
    rpId: string;
    userName: string;
    userDisplayName: string;
    isLocked: boolean;
    onCreate: () => Promise<void>;
    onUnlock: () => void;
    onFallback: () => void;
    onCancel: () => void;
  }): void {
    const shadow = this.#surface.ensure();
    this.#banner?.remove();

    const banner = document.createElement("div");
    banner.className = "ks-banner";
    banner.setAttribute("role", "dialog");
    banner.setAttribute("aria-label", "Save passkey in Keepsake");

    const head = document.createElement("div");
    head.className = "ks-banner-head";
    const headText = document.createElement("div");
    const heading = document.createElement("h2");
    heading.className = "ks-banner-title";
    heading.textContent = options.isLocked ? "Unlock to save passkey" : "Save passkey?";
    const site = document.createElement("div");
    site.className = "ks-banner-site";
    site.textContent = options.rpId;
    headText.append(heading, site);

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "ks-close";
    closeBtn.setAttribute("aria-label", "Close");
    closeBtn.textContent = "×";
    head.append(headText, closeBtn);

    const account = document.createElement("p");
    account.className = "ks-note";
    const label = options.userName || options.userDisplayName || "This account";
    account.textContent = options.isLocked ? `Keepsake is locked. Unlock it to save a passkey for ${label}.` : `Account: ${label}`;

    const problem = document.createElement("p");
    problem.className = "ks-problem";
    problem.hidden = true;

    const actions = document.createElement("div");
    actions.className = "ks-actions";
    const fallbackBtn = document.createElement("button");
    fallbackBtn.type = "button";
    fallbackBtn.className = "ks-btn";
    fallbackBtn.textContent = "Use device";
    const primaryBtn = document.createElement("button");
    primaryBtn.type = "button";
    primaryBtn.className = "ks-btn ks-btn-primary";
    primaryBtn.textContent = options.isLocked ? "Unlock Keepsake" : "Save passkey";
    actions.append(fallbackBtn, primaryBtn);

    const cancel = (): void => {
      this.hide();
      options.onCancel();
    };
    closeBtn.addEventListener("click", cancel);
    fallbackBtn.addEventListener("click", () => {
      this.hide();
      options.onFallback();
    });

    let isBusy = false;
    primaryBtn.addEventListener("click", () => {
      if (options.isLocked) {
        this.hide();
        options.onUnlock();
        options.onCancel();
        return;
      }
      if (isBusy) return;
      isBusy = true;
      primaryBtn.disabled = true;
      fallbackBtn.disabled = true;
      problem.hidden = true;
      options.onCreate().then(
        () => {
          this.hide();
        },
        (error: unknown) => {
          isBusy = false;
          primaryBtn.disabled = false;
          fallbackBtn.disabled = false;
          problem.textContent = error instanceof Error ? error.message : "Couldn't create passkey.";
          problem.hidden = false;
        }
      );
    });

    banner.addEventListener("keydown", (event) => {
      if (event.key === "Escape") cancel();
    });

    banner.append(head, account, problem, actions);
    shadow.append(banner);
    this.#banner = banner;
  }

  showPick(options: {
    rpId: string;
    items: PasskeyChoice[];
    isLocked: boolean;
    onPick: (choice: PasskeyChoice) => Promise<void>;
    onUnlock: () => void;
    onFallback: () => void;
    onCancel: () => void;
  }): void {
    const shadow = this.#surface.ensure();
    this.#banner?.remove();

    const banner = document.createElement("div");
    banner.className = "ks-banner";
    banner.setAttribute("role", "dialog");
    banner.setAttribute("aria-label", "Sign in with passkey");

    const head = document.createElement("div");
    head.className = "ks-banner-head";
    const headText = document.createElement("div");
    const heading = document.createElement("h2");
    heading.className = "ks-banner-title";
    heading.textContent = options.isLocked ? "Unlock for passkeys" : "Sign in with passkey";
    const site = document.createElement("div");
    site.className = "ks-banner-site";
    site.textContent = options.rpId;
    headText.append(heading, site);

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "ks-close";
    closeBtn.setAttribute("aria-label", "Close");
    closeBtn.textContent = "×";
    head.append(headText, closeBtn);

    const problem = document.createElement("p");
    problem.className = "ks-problem";
    problem.hidden = true;

    const list = document.createElement("div");
    list.className = "ks-pk-list";
    let isBusy = false;

    if (options.isLocked) {
      const note = document.createElement("p");
      note.className = "ks-note";
      note.textContent = "Unlock Keepsake to use your saved passkeys for this site.";
      list.append(note);
    } else {
      for (const item of options.items) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "ks-item";
        const title = document.createElement("span");
        title.className = "ks-item-title";
        title.textContent = item.userName || item.userDisplayName || item.title;
        const sub = document.createElement("span");
        sub.className = "ks-item-user";
        sub.textContent = item.title;
        button.append(title, sub);
        button.addEventListener("click", () => {
          if (isBusy) return;
          isBusy = true;
          problem.hidden = true;
          options.onPick(item).then(
            () => {
              this.hide();
            },
            (error: unknown) => {
              isBusy = false;
              problem.textContent = error instanceof Error ? error.message : "Passkey sign-in failed.";
              problem.hidden = false;
            }
          );
        });
        list.append(button);
      }
    }

    const actions = document.createElement("div");
    actions.className = "ks-actions";
    const fallbackBtn = document.createElement("button");
    fallbackBtn.type = "button";
    fallbackBtn.className = "ks-btn";
    fallbackBtn.textContent = "Use device";
    actions.append(fallbackBtn);

    if (options.isLocked) {
      const unlockBtn = document.createElement("button");
      unlockBtn.type = "button";
      unlockBtn.className = "ks-btn ks-btn-primary";
      unlockBtn.textContent = "Unlock Keepsake";
      unlockBtn.addEventListener("click", () => {
        this.hide();
        options.onUnlock();
        options.onCancel();
      });
      actions.append(unlockBtn);
    }

    const cancel = (): void => {
      this.hide();
      options.onCancel();
    };
    closeBtn.addEventListener("click", cancel);
    fallbackBtn.addEventListener("click", () => {
      this.hide();
      options.onFallback();
    });
    banner.addEventListener("keydown", (event) => {
      if (event.key === "Escape") cancel();
    });

    banner.append(head, list, problem, actions);
    shadow.append(banner);
    this.#banner = banner;
  }
}
