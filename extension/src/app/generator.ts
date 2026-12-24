import { ask } from "./api.ts";
import { element, iconButton, report } from "./dom.ts";

const KINDS = [
  ["lower", "a-z"],
  ["upper", "A-Z"],
  ["digits", "0-9"],
  ["symbols", "!@#"],
] as const;
const DEFAULT_LENGTH = "20";
const DEFAULT_WORDS = "6";

export const generator = (use: (password: string) => void) => {
  const style = element(
    "select",
    { "aria-label": "Kind of password" },
    element("option", { value: "password" }, "Random characters"),
    element("option", { value: "passphrase" }, "Words")
  );
  const length = element("input", { type: "range", min: "8", max: "64", value: DEFAULT_LENGTH });
  const words = element("input", { type: "range", min: "4", max: "12", value: DEFAULT_WORDS });
  const count = element("output", { class: "count" });
  const kinds = KINDS.map(([name, label]) => ({ name, label, box: element("input", { type: "checkbox", checked: true }) }));
  const choices = element("div", { class: "choices" }, ...kinds.map(({ label, box }) => element("label", { class: "choice" }, box, label)));
  const settings = element("div", { class: "generator-settings" });

  const showSettings = (): void => {
    const isWords = style.value === "passphrase";
    const [name, slider] = isWords ? ["Words", words] : ["Length", length];
    settings.replaceChildren(element("label", { class: "slider" }, name, slider, count), ...(isWords ? [] : [choices]));
  };

  let pending: Promise<void> | undefined;
  const generate = (): Promise<void> => {
    const isWords = style.value === "passphrase";
    count.textContent = isWords ? words.value : length.value;
    const chosen = kinds.filter(({ box }) => box.checked).map(({ name }) => name);
    for (const { box } of kinds) box.disabled = box.checked && chosen.length === 1;
    const password = isWords
      ? ask("passphrase", { options: JSON.stringify({ words: Number(words.value), separator: "-" }) })
      : ask("password", { options: JSON.stringify({ length: Number(length.value), kinds: chosen, skipLookalikes: false }) });
    const result = password.then(
      (value) => {
        if (pending === result && node.isConnected) use(value);
      },
      (error: unknown) => {
        if (pending === result && node.isConnected) throw error;
      }
    );
    pending = result;
    return result;
  };
  const again = iconButton("refresh", "Another password", generate);
  const node = element("div", { class: "generator" }, element("div", { class: "joined" }, style, again), settings);
  node.addEventListener("input", (event) => {
    if (event.target === style) showSettings();
    generate().catch(report);
  });
  showSettings();
  generate().catch(report);
  return {
    node,
    ready: () => pending,
    cancel: () => {
      pending = undefined;
    },
  };
};
