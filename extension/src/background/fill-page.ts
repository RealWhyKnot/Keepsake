export type Login = { username: string; password: string; code: string };
export type FillOutcome = "filled" | "moved" | "no-fields";

export const fillPage = (expectedOrigin: string, login: Login): FillOutcome => {
  if (location.origin !== expectedOrigin || window.top !== window) return "moved";
  const isSafeForm = (field: HTMLInputElement): boolean => {
    const rawAction = field.form?.getAttribute("action");
    if (rawAction === undefined || rawAction === null || rawAction.trim() === "") return true;
    if (!URL.canParse(rawAction, location.href)) return false;
    const action = new URL(rawAction, location.href);
    if (action.protocol !== "https:" && action.protocol !== "http:") return false;
    return !(location.protocol === "https:" && action.protocol === "http:");
  };
  const isUsable = (field: HTMLInputElement): boolean => {
    const box = field.getBoundingClientRect();
    const isVisible = field.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true });
    const isInViewport = box.bottom > 0 && box.right > 0 && box.top < window.innerHeight && box.left < window.innerWidth;
    return isVisible && isInViewport && isSafeForm(field) && !field.disabled && !field.readOnly && box.width > 8 && box.height > 8;
  };
  const write = (field: HTMLInputElement, value: string): void => {
    field.focus();
    Reflect.set(HTMLInputElement.prototype, "value", value, field);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const fields = [...document.querySelectorAll("input")].filter(isUsable);
  const passwords = fields.filter((field) => field.type === "password" && field.autocomplete !== "new-password");
  const password = passwords.find((field) => field === document.activeElement) ?? passwords[0];
  const isTextField = (field: HTMLInputElement): boolean => ["text", "email", "tel"].includes(field.type) && field.autocomplete !== "one-time-code";
  const isNamed = (field: HTMLInputElement): boolean =>
    field.type === "email" || /username|email/.test(field.autocomplete) || /user|email|login|account/i.test(`${field.name} ${field.id}`);
  const candidates = password === undefined ? fields : fields.slice(0, fields.indexOf(password)).filter((field) => field.form === password.form);
  const names = candidates.filter(isTextField);
  const username = names.findLast(isNamed) ?? (password === undefined ? undefined : names.at(-1));
  const code = fields.find((field) => field.autocomplete === "one-time-code");
  if (username !== undefined && login.username !== "") write(username, login.username);
  if (code !== undefined && login.code !== "") write(code, login.code);
  if (password !== undefined && login.password !== "") write(password, login.password);
  return username === undefined && password === undefined && code === undefined ? "no-fields" : "filled";
};
