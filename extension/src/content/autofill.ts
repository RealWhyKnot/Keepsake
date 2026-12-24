import { isFillSuggestionAnswer, isSavePrompt, isSuggestAnswer, type SavePrompt } from "../shared/content-messages.ts";
import { check, type Guard, isFlag, isText, shape } from "../shared/shape.ts";
import { KeepsakeOverlay } from "./overlay.ts";

const isReply = shape({ value: (value: unknown): value is unknown => value !== undefined });
const isProblem = shape({ problem: isText });
const isSavedAnswer = shape({ isSaved: isFlag });
const isDismissedAnswer = shape({ isDismissed: isFlag });
const isOpenedAnswer = shape({ isOpened: isFlag });

const noteFailure = (error: unknown): void => {
  console.debug("keepsake content:", error);
};

const askBackground = async <Result>(message: object, guard: Guard<Result>): Promise<Result | undefined> => {
  try {
    const raw: unknown = await chrome.runtime.sendMessage(message);
    if (isProblem(raw)) throw new Error(raw.problem);
    if (!isReply(raw)) return undefined;
    return check(guard, raw.value, "the Keepsake response");
  } catch (error) {
    if (error instanceof Error && /Extension context invalidated|Receiving end does not exist/.test(error.message)) {
      return undefined;
    }
    throw error;
  }
};

const isSafeTarget = (rawAction: string | null | undefined): boolean => {
  if (rawAction === undefined || rawAction === null || rawAction.trim() === "") return true;
  if (!URL.canParse(rawAction, location.href)) return false;
  const action = new URL(rawAction, location.href);
  if (action.protocol !== "https:" && action.protocol !== "http:") return false;
  return !(location.protocol === "https:" && action.protocol === "http:");
};

const isSafeForm = (field: HTMLInputElement): boolean => {
  const form = field.form;
  if (form === null) return true;
  if (!isSafeTarget(form.getAttribute("action"))) return false;
  for (const submitter of document.querySelectorAll<HTMLButtonElement | HTMLInputElement>("[formaction]")) {
    if (submitter.form === form && !isSafeTarget(submitter.getAttribute("formaction"))) return false;
  }
  return true;
};

const isUsableInput = (field: HTMLInputElement): boolean => {
  const box = field.getBoundingClientRect();
  const isVisible = field.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true });
  return isVisible && isSafeForm(field) && !field.disabled && !field.readOnly && box.width > 8 && box.height > 8;
};

const isTextField = (field: HTMLInputElement): boolean => ["text", "email", "tel"].includes(field.type) && field.autocomplete !== "one-time-code";

const isNamedUserField = (field: HTMLInputElement): boolean =>
  field.type === "email" || /username|email/.test(field.autocomplete) || /user|email|login|account/i.test(`${field.name} ${field.id}`);

const isPasswordField = (field: HTMLInputElement): boolean => field.type === "password" && field.autocomplete !== "new-password";

const usableInputs = (root: ParentNode = document): HTMLInputElement[] => [...root.querySelectorAll("input")].filter(isUsableInput);

const hasLoginPasswordInScope = (field: HTMLInputElement): boolean => {
  const scope: ParentNode = field.form ?? document;
  return usableInputs(scope).some(isPasswordField);
};

const isSignInField = (field: HTMLInputElement): boolean => {
  if (!isUsableInput(field)) return false;
  if (isPasswordField(field)) return true;
  if (field.autocomplete === "one-time-code") return true;
  if (!isTextField(field)) return false;
  if (field.getAttribute("role") === "searchbox" || /search|query/i.test(`${field.name} ${field.id}`)) return false;
  return isNamedUserField(field) || hasLoginPasswordInScope(field);
};

const writeInput = (field: HTMLInputElement, value: string): void => {
  field.focus();
  Reflect.set(HTMLInputElement.prototype, "value", value, field);
  field.dispatchEvent(new Event("input", { bubbles: true }));
  field.dispatchEvent(new Event("change", { bubbles: true }));
};

const fillFormFields = (anchor: HTMLInputElement, login: { username: string; password: string; code: string }): void => {
  const fields = usableInputs(document);
  const sameScope = (candidate: HTMLInputElement): boolean => anchor.form === null || candidate.form === anchor.form;
  const scoped = fields.filter(sameScope);
  const passwords = scoped.filter(isPasswordField);
  const password = isPasswordField(anchor) ? anchor : passwords[0];
  const candidates = password === undefined ? scoped : scoped.slice(0, scoped.indexOf(password));
  const names = candidates.filter(isTextField);
  const username = isTextField(anchor) ? anchor : (names.findLast(isNamedUserField) ?? (password === undefined ? undefined : names.at(-1)));
  const code = anchor.autocomplete === "one-time-code" ? anchor : scoped.find((field) => field.autocomplete === "one-time-code");
  if (username !== undefined && login.username !== "") writeInput(username, login.username);
  if (code !== undefined && login.code !== "") writeInput(code, login.code);
  if (password !== undefined && login.password !== "") writeInput(password, login.password);
};

const extractSubmittedLogin = (container: ParentNode): { username: string; password: string } | undefined => {
  const fields = [...container.querySelectorAll("input")].filter((field) => !field.disabled && isSafeForm(field));
  const passwords = fields.filter((field) => field.type === "password" && field.value !== "");
  if (passwords.length === 0) return undefined;
  const newPassword = passwords.find((field) => field.autocomplete === "new-password");
  const chosenPassword = newPassword ?? passwords.at(-1);
  if (chosenPassword === undefined || chosenPassword.value === "") return undefined;
  const before = fields.slice(0, fields.indexOf(chosenPassword));
  const names = before.filter((field) => isTextField(field) && field.value.trim() !== "");
  const usernameField = names.findLast(isNamedUserField) ?? names.at(-1);
  return { username: usernameField?.value.trim() ?? "", password: chosenPassword.value };
};

if (window.top === window && document.documentElement instanceof HTMLElement) {
  const overlay = new KeepsakeOverlay();
  let focusedField: HTMLInputElement | undefined;
  let suggestRequestId = 0;
  let lastCaptureSignature = "";
  let lastCaptureAtMs = 0;

  const presentSavePrompt = (prompt: SavePrompt): void => {
    if (prompt.action === "none") return;
    overlay.showSaveBanner(
      prompt,
      async (title, username) => {
        await askBackground({ content: "saveCaptured", title, username }, isSavedAnswer);
      },
      () => {
        void askBackground({ content: "dismissCaptured" }, isDismissedAnswer).catch(noteFailure);
      }
    );
  };

  const openSuggestions = (field: HTMLInputElement): void => {
    if (!isSignInField(field)) {
      overlay.hideMenu();
      return;
    }
    focusedField = field;
    const requestId = ++suggestRequestId;
    void askBackground({ content: "suggest" }, isSuggestAnswer)
      .then((answer) => {
        if (requestId !== suggestRequestId || document.activeElement !== field || answer === undefined) return;
        if (answer.status === "open" && answer.items.length > 0) {
          overlay.showMenu(field, {
            kind: "items",
            items: answer.items,
            onPick: (id) => {
              void askBackground({ content: "fillSuggestion", id }, isFillSuggestionAnswer)
                .then((login) => {
                  if (login !== undefined && field.isConnected && isSafeForm(field)) {
                    fillFormFields(field, login);
                  }
                })
                .catch(noteFailure);
            },
          });
        } else if (answer.status === "locked" && (isPasswordField(field) || hasLoginPasswordInScope(field))) {
          overlay.showMenu(field, {
            kind: "locked",
            onUnlock: () => {
              void askBackground({ content: "openUnlock" }, isOpenedAnswer).catch(noteFailure);
            },
          });
        } else {
          overlay.hideMenu();
        }
      })
      .catch(noteFailure);
  };

  const captureFrom = (container: ParentNode): void => {
    const credentials = extractSubmittedLogin(container);
    if (credentials === undefined) return;
    const signature = `${credentials.username}\0${credentials.password.length}`;
    const now = Date.now();
    if (signature === lastCaptureSignature && now - lastCaptureAtMs < 1500) return;
    lastCaptureSignature = signature;
    lastCaptureAtMs = now;
    overlay.hideMenu();
    void askBackground(
      {
        content: "captureLogin",
        username: credentials.username,
        password: credentials.password,
        title: document.title,
      },
      isSavePrompt
    )
      .then((prompt) => {
        if (prompt !== undefined) presentSavePrompt(prompt);
      })
      .catch(noteFailure);
  };

  document.addEventListener(
    "focusin",
    (event) => {
      if (event.target instanceof HTMLInputElement && isSignInField(event.target)) {
        openSuggestions(event.target);
      } else {
        focusedField = undefined;
        overlay.hideMenu();
      }
    },
    true
  );

  document.addEventListener(
    "click",
    (event) => {
      if (event.target instanceof HTMLInputElement && event.target === focusedField && !overlay.isMenuOpen) {
        openSuggestions(event.target);
        return;
      }
      if (event.target instanceof Element) {
        const submitter = event.target.closest<HTMLButtonElement | HTMLInputElement>('button[type="submit"], button:not([type]), input[type="submit"]');
        if (submitter !== null) {
          const scope: ParentNode = submitter.form ?? document;
          captureFrom(scope);
        }
      }
    },
    true
  );

  document.addEventListener(
    "focusout",
    () => {
      focusedField = undefined;
      overlay.hideMenu();
    },
    true
  );

  document.addEventListener(
    "keydown",
    (event) => {
      if (focusedField === undefined) return;
      if (overlay.isMenuOpen) {
        if (event.key === "ArrowDown") {
          event.preventDefault();
          overlay.moveSelection(1);
          return;
        }
        if (event.key === "ArrowUp") {
          event.preventDefault();
          overlay.moveSelection(-1);
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          overlay.hideMenu();
          return;
        }
        if (event.key === "Enter" && overlay.chooseActive()) {
          event.preventDefault();
          return;
        }
      }
      if (event.key === "Enter" && focusedField.type === "password" && focusedField.value !== "") {
        captureFrom(focusedField.form ?? document);
      }
    },
    true
  );

  document.addEventListener(
    "submit",
    (event) => {
      if (event.target instanceof HTMLFormElement) captureFrom(event.target);
    },
    true
  );

  const reposition = (): void => {
    if (overlay.isMenuOpen) overlay.repositionMenu();
  };
  window.addEventListener("scroll", reposition, true);
  window.addEventListener("resize", reposition);

  void askBackground({ content: "pendingSave" }, isSavePrompt)
    .then((prompt) => {
      if (prompt !== undefined) presentSavePrompt(prompt);
    })
    .catch(noteFailure);
}
