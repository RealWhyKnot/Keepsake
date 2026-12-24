import { openFullPage, watchVault } from "#platform/page";
import { ask } from "./api.ts";
import { element, messageOf, report, textButton, topDialog } from "./dom.ts";
import { lockView } from "./lock-view.ts";
import { setupView } from "./setup-view.ts";
import { VaultView } from "./vault-view.ts";

const ACTIVE_STEP_MS = 5_000;
const root = element("div", { class: "root" });

let vault: VaultView | undefined;
let pending: Promise<void> | undefined;
let needsRefresh = false;

const closeVault = (): void => {
  vault?.close();
  vault = undefined;
  root.replaceChildren();
  for (const dialog of document.querySelectorAll("dialog")) {
    dialog.close();
    dialog.remove();
  }
};

const show = async (): Promise<void> => {
  const state = await ask("state");
  if (needsRefresh) return;
  if (state.lock === "open") {
    vault ??= new VaultView({ openFullPage, refresh }, state);
    if (!vault.node.isConnected) root.replaceChildren(vault.node);
    await vault.refresh(state);
    return;
  }
  closeVault();
  if (state.lock === "new") {
    if (openFullPage) await openFullPage();
    else root.replaceChildren(setupView(refresh));
    return;
  }
  root.replaceChildren(lockView(state.username, refresh));
  root.querySelector("input")?.focus();
};

const render = async (): Promise<void> => {
  try {
    await show();
  } catch (error) {
    if (needsRefresh) return;
    closeVault();
    const lines = [element("h1", {}, "Keepsake couldn't open"), element("p", { class: "problem", role: "alert" }, messageOf(error))];
    root.replaceChildren(
      element(
        "main",
        { class: "centered" },
        ...lines,
        textButton("Try again", () => location.reload(), { class: "primary" })
      )
    );
  }
};

const update = async (): Promise<void> => {
  try {
    while (needsRefresh) {
      needsRefresh = false;
      await render();
    }
  } finally {
    pending = undefined;
  }
};

const refresh = (): Promise<void> => {
  needsRefresh = true;
  pending ??= update();
  return pending;
};

let toldActiveAtMs = 0;

const tellActive = (event: Event): void => {
  const isDue = Date.now() - toldActiveAtMs >= ACTIVE_STEP_MS;
  if (!event.isTrusted || !isDue || vault === undefined) return;
  toldActiveAtMs = Date.now();
  ask("active").catch(report);
};

for (const kind of ["pointerdown", "keydown"]) document.addEventListener(kind, tellActive, { capture: true });
document.body.dataset.view = openFullPage ? "popup" : "page";
document.body.append(root);

window.addEventListener("keepsake-back", (event) => {
  const dialog = topDialog();
  const menu = document.querySelector(":popover-open");
  if (dialog) dialog.close();
  else if (menu instanceof HTMLElement) menu.hidePopover();
  else if (vault?.goBack() !== true) {
    const back = root.querySelector<HTMLButtonElement>("[data-setup-back]");
    if (!back) return;
    if (!back.closest("form")?.querySelector("[type=submit]:disabled")) back.click();
  }
  event.preventDefault();
});

watchVault((isLocked) => {
  if (isLocked) closeVault();
  refresh().catch(report);
}, report);
refresh().catch(report);
