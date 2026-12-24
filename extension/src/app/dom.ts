import { device } from "#platform/page";
import { icon, type IconName } from "./icons.ts";

type Attributes = Record<string, string | boolean | undefined>;
export type Child = Node | string;

export const element = <Tag extends keyof HTMLElementTagNameMap>(tag: Tag, attributes: Attributes = {}, ...children: Child[]): HTMLElementTagNameMap[Tag] => {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === true) node.setAttribute(name, "");
    else if (typeof value === "string") node.setAttribute(name, value);
  }
  node.append(...children);
  return node;
};

export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const noticeTimers = new WeakMap<HTMLElement, number>();
const doneTimers = new WeakMap<HTMLButtonElement, number>();
const NOTICE_MS = 2_500;
const DONE_MS = 1_500;
const PROBLEM_NOTICE_MS = 7_000;

export const topDialog = (): HTMLDialogElement | undefined => [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].at(-1);

const findNotice = (): HTMLElement => {
  const target = topDialog() ?? document.body;
  const mounted = target.querySelector<HTMLElement>(":scope > .notice");
  if (mounted !== null) return mounted;
  const notice = element("p", { class: "notice", role: "status", hidden: true });
  target.append(notice);
  return notice;
};

const showNotice = (text: string, kind: "done" | "problem", durationMs: number): void => {
  const notice = findNotice();
  notice.textContent = text;
  notice.dataset.kind = kind;
  notice.hidden = false;
  clearTimeout(noticeTimers.get(notice));
  noticeTimers.set(
    notice,
    window.setTimeout(() => {
      notice.hidden = true;
      notice.textContent = "";
      noticeTimers.delete(notice);
    }, durationMs)
  );
};

export const tell = (text: string): void => {
  showNotice(text, "done", NOTICE_MS);
};

export const report = (error: unknown): void => {
  showNotice(messageOf(error), "problem", PROBLEM_NOTICE_MS);
};

export const onClick = (button: HTMLButtonElement, action: () => Promise<void> | void): HTMLButtonElement => {
  const run = async (): Promise<void> => {
    if (button.getAttribute("aria-busy") === "true") return;
    button.setAttribute("aria-busy", "true");
    try {
      await action();
    } finally {
      button.removeAttribute("aria-busy");
    }
  };
  button.addEventListener("click", () => {
    run().catch(report);
  });
  return button;
};

export const textButton = (label: string, action: () => Promise<void> | void, attributes: Attributes = {}): HTMLButtonElement =>
  onClick(element("button", { type: "button", ...attributes }, label), action);

export const iconButton = (name: IconName, label: string, action: () => Promise<void> | void): HTMLButtonElement =>
  onClick(element("button", { type: "button", class: "icon-button", title: label, "aria-label": label }, icon(name)), action);

export const markDone = (button: HTMLButtonElement, name: IconName): void => {
  button.replaceChildren(icon("check"));
  button.dataset.done = "true";
  clearTimeout(doneTimers.get(button));
  button.title = "Copied";
  doneTimers.set(
    button,
    window.setTimeout(() => {
      button.replaceChildren(icon(name));
      button.title = button.getAttribute("aria-label") ?? "";
      delete button.dataset.done;
      doneTimers.delete(button);
    }, DONE_MS)
  );
};

const logo = (): HTMLImageElement => element("img", { src: "icons/128.png", width: "36", height: "36", alt: "" });
export const brand = (): HTMLElement => element("div", { class: "brand" }, logo(), "Keepsake");

export const authHeading = (title: string): HTMLElement => element("header", { class: "auth-heading" }, logo(), element("h1", {}, title));

export const revealButton = (label: string, change: (isVisible: boolean) => void): HTMLButtonElement => {
  const button = iconButton("show", `Show ${label}`, () => {
    const isVisible = button.getAttribute("aria-pressed") !== "true";
    change(isVisible);
    button.setAttribute("aria-pressed", String(isVisible));
    button.title = `${isVisible ? "Hide" : "Show"} ${label}`;
    button.setAttribute("aria-label", button.title);
    button.replaceChildren(icon(isVisible ? "hide" : "show"));
  });
  button.setAttribute("aria-pressed", "false");
  return button;
};

export const field = (label: string, control: HTMLElement, ...extras: Child[]): HTMLLabelElement =>
  element("label", { class: "field" }, element("span", { class: "field-label" }, label), control, ...extras);

export const secretField = (label: string, input: HTMLInputElement, ...extras: Child[]): HTMLElement => {
  input.spellcheck = false;
  input.autocomplete = "off";
  input.setAttribute("data-1p-ignore", "true");
  input.setAttribute("data-lpignore", "true");
  input.setAttribute("data-bwignore", "true");
  input.placeholder ||= " ";
  const reveal = revealButton(label.toLowerCase(), (isVisible) => {
    input.type = isVisible ? "text" : "password";
  });
  input.addEventListener("input", () => {
    if (input.value === "" && input.type === "text") reveal.click();
  });
  return element("div", { class: "field" }, element("div", { class: "secret-input" }, field(label, input), reveal), ...extras);
};

export const clearSecret = (input: HTMLInputElement): void => {
  input.value = "";
  input.dispatchEvent(new Event("input"));
};

const progress = new Map([
  ["Unlock", "Unlocking…"],
  ["Sign in", "Signing in…"],
  ["Create vault", "Creating vault…"],
  ["Import", "Importing…"],
  ["Export", "Exporting…"],
  ["Change password", "Changing password…"],
]);

export const form = (submitLabel: string, fields: Child[], action: () => Promise<void>, ...actions: Child[]): HTMLFormElement => {
  const submit = element("button", { type: "submit", class: "primary" }, submitLabel);
  const problem = element("p", { class: "problem", role: "alert" });
  const node = element("form", {}, ...fields, element("div", { class: "actions" }, submit, ...actions, problem));
  node.addEventListener("submit", (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    submit.setAttribute("aria-busy", "true");
    submit.textContent = progress.get(submitLabel) ?? submitLabel;
    problem.textContent = "";
    action()
      .catch((error: unknown) => {
        problem.textContent = messageOf(error);
      })
      .finally(() => {
        submit.disabled = false;
        submit.textContent = submitLabel;
        submit.removeAttribute("aria-busy");
      });
  });
  return node;
};

export const showDialog = (title: string, ...children: Child[]): HTMLDialogElement => {
  const close = iconButton("remove", "Close", () => {
    dialog.close();
  });
  const dialog = element("dialog", { "aria-label": title }, element("header", { class: "dialog-header" }, element("h2", {}, title), close), ...children);
  dialog.addEventListener("close", () => {
    dialog.remove();
  });
  document.body.append(dialog);
  dialog.showModal();
  if (!matchMedia("(pointer: coarse)").matches) dialog.querySelector<HTMLInputElement>("input:not([hidden])")?.focus();
  return dialog;
};

export const confirmChoice = (title: string, detail: string, confirmLabel: string, cancelLabel = "Cancel"): Promise<boolean> =>
  new Promise((resolve) => {
    let isConfirmed = false;
    const confirm = textButton(
      confirmLabel,
      () => {
        isConfirmed = true;
        dialog.close();
      },
      { class: "danger" }
    );
    const cancel = textButton(cancelLabel, () => {
      dialog.close();
    });
    const dialog = showDialog(title, element("p", {}, detail), element("div", { class: "actions" }, confirm, cancel));
    dialog.addEventListener("close", () => {
      resolve(isConfirmed);
    });
    cancel.focus();
  });

export const confirmSignOut = (): Promise<boolean> =>
  confirmChoice(`Sign out of this ${device}?`, "Unsynced edits will be lost. You’ll need your Secret Key to sign in again.", "Sign out");
