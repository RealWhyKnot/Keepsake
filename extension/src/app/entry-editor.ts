import type { Entry, EntryData } from "../shared/models.ts";
import { ask } from "./api.ts";
import { element, field, form, iconButton, secretField, textButton } from "./dom.ts";
import type { PlacedGroup } from "./group-tree.ts";
import { icon } from "./icons.ts";
import { generator } from "./generator.ts";

type EditorOptions = {
  id: string | null;
  entry: Entry | undefined;
  group: string | null;
  tag: string | undefined;
  site: string | undefined;
  groups: PlacedGroup[];
  saved: (id: string) => Promise<void>;
  cancel: () => Promise<void>;
};

const EMPTY: EntryData = { title: "", username: "", password: "", urls: [], notes: "", otp: "", tags: [], custom: [] };

const splitText = (text: string, separator: string): string[] =>
  text
    .split(separator)
    .map((part) => part.trim())
    .filter((part) => part !== "");

const customRow = (custom: EntryData["custom"][number], isNew: boolean): { node: HTMLElement; read: () => EntryData["custom"] } => {
  const name = element("input", { type: "text", value: custom.name, "aria-label": "Field name", autocomplete: "off" });
  const value = element("input", {
    type: custom.isHidden ? "password" : "text",
    value: custom.value,
    spellcheck: "false",
    "aria-label": "Field value",
    autocomplete: "off",
  });
  const isHidden = element("input", { type: "checkbox", checked: custom.isHidden });
  isHidden.addEventListener("change", () => {
    value.type = isHidden.checked ? "password" : "text";
  });
  const node = element("div", { class: "custom-field" }, field("Name", name), field("Value", value), element("label", { class: "choice" }, isHidden, "Hidden"));
  node.append(
    iconButton("remove", "Remove field", () => {
      node.remove();
    })
  );
  if (isNew) queueMicrotask(() => name.focus());
  const read = (): EntryData["custom"] =>
    node.parentElement !== null && (name.value !== "" || value.value !== "")
      ? [{ name: name.value || "Field", value: value.value, isHidden: isHidden.checked }]
      : [];
  return { node, read };
};

const passwordField = (value: string) => {
  const input = element("input", { type: "password", value, autocomplete: "off", spellcheck: "false", "data-field": "entry-password" });
  const slot = element("div", { class: "generator-slot" });
  const control = secretField("Password", input);
  let active: ReturnType<typeof generator> | undefined;
  input.addEventListener("input", () => active?.cancel());
  const toggle = textButton(
    "Generate",
    () => {
      if (active) {
        active = undefined;
        slot.replaceChildren();
        toggle.setAttribute("aria-expanded", "false");
        return;
      }
      toggle.setAttribute("aria-expanded", "true");
      active = generator((password) => {
        input.value = password;
        if (input.type === "password") control.querySelector("button")?.click();
      });
      slot.replaceChildren(active.node);
    },
    { "aria-expanded": "false" }
  );
  const line = element("div", { class: "password-line" }, control, toggle);
  return { nodes: [line, slot], input, ready: () => active?.ready() };
};

export const entryEditor = (options: EditorOptions) => {
  const data = options.entry?.data ?? {
    ...EMPTY,
    tags: options.tag === undefined ? [] : [options.tag],
    urls: options.site === undefined ? [] : [options.site],
    title: options.site ?? "",
  };
  const title = element("input", { type: "text", value: data.title, required: true, autocomplete: "off" });
  const username = element("input", { type: "text", value: data.username, autocomplete: "off", spellcheck: "false" });
  const password = passwordField(data.password);
  const urls = element("textarea", { rows: "2", spellcheck: "false" }, data.urls.join("\n"));
  const otp = element("input", { type: "password", value: data.otp, autocomplete: "off", spellcheck: "false" });
  const notes = element("textarea", { rows: "4" }, data.notes);
  const tags = element("input", { type: "text", value: data.tags.join(", "), autocomplete: "off" });
  const group = element("select", {}, element("option", { value: "" }, "None"));
  for (const { id, name, depth } of options.groups)
    group.append(
      element("option", { value: id, selected: id === (options.entry ? options.entry.group : options.group) }, "\u2003".repeat(Math.min(4, depth)) + name)
    );
  const customs = data.custom.map((custom) => customRow(custom, false));
  const customList = element("div", { class: "custom-fields" }, ...customs.map(({ node }) => node));
  const addCustom = textButton("Add field", () => {
    const added = customRow({ name: "", value: "", isHidden: false }, true);
    customs.push(added);
    customList.append(added.node);
  });

  addCustom.prepend(icon("plus"));
  const read = (): EntryData => ({
    title: title.value.trim(),
    username: username.value,
    password: password.input.value,
    urls: splitText(urls.value, "\n"),
    notes: notes.value,
    otp: otp.value.trim(),
    tags: splitText(tags.value, ","),
    custom: customs.flatMap(({ read }) => read()),
  });
  const snapshot = (): string => JSON.stringify([read(), group.value]);
  const original = snapshot();
  const save = async (): Promise<void> => {
    if (!title.value.trim()) {
      title.focus();
      throw new Error("Enter a title.");
    }
    fields.inert = true;
    try {
      await password.ready();
      const edited = read();
      if (edited.otp !== "") await ask("code", { setup: edited.otp });
      if (!editor.isConnected) return;
      const { id } = await ask("saveEntry", { id: options.id, data: edited, group: group.value === "" ? null : group.value });
      await options.saved(id);
    } finally {
      fields.inert = false;
    }
  };
  const more = element(
    "details",
    { class: "more", open: data.otp !== "" || data.tags.length > 0 || data.custom.length > 0 },
    element("summary", {}, "One-time code, tags and extra fields"),
    secretField("One-time code setup", otp, element("small", {}, "The setup key or otpauth link")),
    field("Tags", tags, element("small", {}, "Separate tags with commas")),
    element("div", { class: "field" }, element("span", { class: "field-label" }, "Extra fields"), customList, addCustom)
  );
  const fields = element(
    "div",
    { class: "editor-fields" },
    field("Title", title),
    field("Username", username),
    ...password.nodes,
    field("Sites", urls, element("small", {}, "One per line")),
    ...(options.groups.length === 0 ? [] : [field("Group", group)]),
    field("Notes", notes),
    more
  );
  const heading = element("h2", {}, options.id === null ? "New entry" : "Edit entry");
  const cancel = textButton("Cancel", options.cancel);
  const editor = form("Save", [fields], save, cancel);
  editor.querySelector("[type=submit]")?.setAttribute("aria-keyshortcuts", "Control+Enter Meta+Enter");
  editor.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey) || event.isComposing) return;
    event.preventDefault();
    if (!event.repeat) editor.requestSubmit();
  });
  queueMicrotask(() => title.focus());
  return {
    node: element("article", { class: "entry editor" }, heading, editor),
    hasChanges: () => snapshot() !== original,
    isSaving: () => editor.querySelector("[type=submit]:disabled") !== null,
  };
};
