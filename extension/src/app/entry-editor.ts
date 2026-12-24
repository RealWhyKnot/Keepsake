import { bytesToBase64, formatBytes } from "../shared/bytes.ts";
import type { AttachmentMeta, Entry, EntryData, PasskeyCredential } from "../shared/models.ts";
import { ask } from "./api.ts";
import { element, field, form, iconButton, report, secretField, textButton } from "./dom.ts";
import type { PlacedGroup } from "./group-tree.ts";
import { icon } from "./icons.ts";
import { generator } from "./generator.ts";

type EditorOptions = {
  id: string | null;
  vaultId: string | undefined;
  entry: Entry | undefined;
  group: string | null;
  tag: string | undefined;
  site: string | undefined;
  groups: PlacedGroup[];
  saved: (id: string) => Promise<void>;
  cancel: () => Promise<void>;
};

const EMPTY: EntryData = {
  title: "",
  username: "",
  password: "",
  urls: [],
  notes: "",
  otp: "",
  tags: [],
  custom: [],
  attachments: [],
  passkeys: [],
};
const CHUNK_SIZE = 65_536;
const CHUNKS_PER_BATCH = 16;
const MAX_ATTACHMENT_BYTES = 52_428_800;

const uploadFile = async (file: File): Promise<AttachmentMeta> => {
  if (file.size > MAX_ATTACHMENT_BYTES) throw new Error("Attachments can be at most 50 MB.");
  const { id, key } = await ask("prepareAttachment");
  try {
    const batchBytes = CHUNK_SIZE * CHUNKS_PER_BATCH;
    if (file.size === 0) {
      await ask("uploadAttachmentBatch", { id, key, startIndex: 0, isFinal: true, dataBase64: "" });
    } else {
      let startIndex = 0;
      for (let offset = 0; offset < file.size; offset += batchBytes) {
        const end = Math.min(offset + batchBytes, file.size);
        const bytes = new Uint8Array(await file.slice(offset, end).arrayBuffer());
        const isFinal = end >= file.size;
        const dataBase64 = bytesToBase64(bytes);
        bytes.fill(0);
        await ask("uploadAttachmentBatch", { id, key, startIndex, isFinal, dataBase64 });
        startIndex += Math.ceil((end - offset) / CHUNK_SIZE);
      }
    }
    return {
      id,
      name: file.name || "attachment",
      mime: file.type || "application/octet-stream",
      size: file.size,
      chunkSize: CHUNK_SIZE,
      key,
    };
  } catch (error) {
    await ask("deleteAttachment", { id }).catch((cleanupError: unknown) => {
      console.warn("cleaning up unfinished attachment failed", cleanupError);
    });
    throw error;
  }
};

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

  const attachments: AttachmentMeta[] = [...data.attachments];
  const addedAttachmentIds = new Set<string>();
  const removedAttachmentIds = new Set<string>();
  const attachmentList = element("ul", { class: "devices" });
  const renderAttachments = (): void => {
    attachmentList.replaceChildren(
      ...attachments.map((item) =>
        element(
          "li",
          {},
          element("span", {}, item.name, element("small", {}, formatBytes(item.size))),
          iconButton("remove", `Remove ${item.name}`, () => {
            const index = attachments.findIndex((candidate) => candidate.id === item.id);
            if (index >= 0) attachments.splice(index, 1);
            if (addedAttachmentIds.has(item.id)) {
              addedAttachmentIds.delete(item.id);
              ask("deleteAttachment", { id: item.id }).catch(report);
            } else {
              removedAttachmentIds.add(item.id);
            }
            renderAttachments();
          })
        )
      )
    );
  };
  renderAttachments();
  const filePicker = element("input", { type: "file", hidden: true });
  const attachButton = textButton("Attach file", () => filePicker.click());
  attachButton.prepend(icon("paperclip"));
  filePicker.addEventListener("change", () => {
    const chosen = filePicker.files?.[0];
    filePicker.value = "";
    if (chosen === undefined) return;
    attachButton.disabled = true;
    uploadFile(chosen)
      .then((meta) => {
        if (!editor.isConnected) {
          ask("deleteAttachment", { id: meta.id }).catch(report);
          return;
        }
        attachments.push(meta);
        addedAttachmentIds.add(meta.id);
        renderAttachments();
      })
      .catch(report)
      .finally(() => {
        attachButton.disabled = false;
      });
  });

  const passkeys: PasskeyCredential[] = [...data.passkeys];
  const passkeyList = element("div", { class: "attachment-list" });
  const renderPasskeys = (): void => {
    passkeyList.replaceChildren(
      ...passkeys.map((item) =>
        element(
          "div",
          { class: "attachment-row" },
          element("span", { class: "value" }, item.userName === "" ? item.rpId : `${item.rpId} (${item.userName})`),
          iconButton("remove", `Remove passkey ${item.rpId}`, () => {
            const index = passkeys.findIndex((candidate) => candidate.credentialId === item.credentialId);
            if (index >= 0) passkeys.splice(index, 1);
            renderPasskeys();
          })
        )
      )
    );
  };
  renderPasskeys();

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
    attachments: [...attachments],
    passkeys: [...passkeys],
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
      const { id } =
        options.vaultId === undefined
          ? await ask("saveEntry", { id: options.id, data: edited, group: group.value === "" ? null : group.value })
          : await ask("saveSharedEntry", {
              vaultId: options.vaultId,
              id: options.id,
              data: edited,
              group: group.value === "" ? null : group.value,
            });
      addedAttachmentIds.clear();
      for (const removedId of removedAttachmentIds) {
        ask("deleteAttachment", { id: removedId }).catch(report);
      }
      removedAttachmentIds.clear();
      await options.saved(id);
    } finally {
      fields.inert = false;
    }
  };
  const more = element(
    "details",
    {
      class: "more",
      open: data.otp !== "" || data.tags.length > 0 || data.custom.length > 0 || data.attachments.length > 0 || data.passkeys.length > 0,
    },
    element("summary", {}, "One-time code, tags, files and extra fields"),
    secretField("One-time code setup", otp, element("small", {}, "The setup key or otpauth link")),
    field("Tags", tags, element("small", {}, "Separate tags with commas")),
    ...(passkeys.length === 0 ? [] : [element("div", { class: "field" }, element("span", { class: "field-label" }, "Passkeys"), passkeyList)]),
    element("div", { class: "field" }, element("span", { class: "field-label" }, "Attachments"), attachmentList, filePicker, attachButton),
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
  const cancel = textButton("Cancel", async () => {
    for (const orphanId of addedAttachmentIds) {
      ask("deleteAttachment", { id: orphanId }).catch(report);
    }
    addedAttachmentIds.clear();
    await options.cancel();
  });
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
