import { saveFile } from "#platform/page";
import { base64ToBytes, formatBytes } from "../shared/bytes.ts";
import type { AttachmentMeta, Entry, EntryData, PasskeyCredential } from "../shared/models.ts";
import { ask, copyButton } from "./api.ts";
import { type Child, confirmChoice, element, iconButton, messageOf, revealButton, textButton } from "./dom.ts";
import { entryMark } from "./entry-list.ts";
import { icon, type IconName } from "./icons.ts";

const MASK = "\u2022".repeat(10);
const CODE_CHECK_MS = 1_000;

type DetailActions = {
  signal: AbortSignal;
  group: string | undefined;
  vaultId: string | undefined;
  edit: (() => Promise<void>) | undefined;
  changed: () => Promise<void>;
  tag: (name: string) => Promise<void>;
  fill: (() => Promise<void>) | undefined;
  autoType: (() => Promise<void>) | undefined;
};

const row = (glyph: IconName, label: string, value: Child, ...buttons: HTMLButtonElement[]): HTMLElement =>
  element(
    "div",
    { class: buttons.length && glyph !== "site" ? "detail copyable" : "detail" },
    element("dt", {}, icon(glyph), label),
    element("dd", {}, value, ...(buttons.length ? [element("span", { class: "detail-actions" }, ...buttons)] : []))
  );

const plainRow = (glyph: IconName, label: string, value: string): HTMLElement =>
  row(
    glyph,
    label,
    element("span", { class: "value" }, value),
    copyButton(label.toLowerCase(), () => value)
  );

const hiddenRow = (glyph: IconName, label: string, value: string): HTMLElement => {
  const shown = element("span", { class: "value secret" }, MASK);
  const reveal = revealButton(label.toLowerCase(), (isVisible) => {
    shown.textContent = isVisible ? value : MASK;
  });
  return row(
    glyph,
    label,
    shown,
    reveal,
    copyButton(label.toLowerCase(), () => value)
  );
};

const codeRow = (setup: string, signal: AbortSignal): HTMLElement => {
  const digits = element("span", { class: "code" }, "\u2026");
  const timer = element("span", { class: "code-timer" });
  const namespace = "http://www.w3.org/2000/svg";
  const dial = document.createElementNS(namespace, "svg");
  dial.setAttribute("viewBox", "0 0 32 32");
  dial.setAttribute("aria-hidden", "true");
  const arc = document.createElementNS(namespace, "circle");
  arc.setAttribute("cx", "16");
  arc.setAttribute("cy", "16");
  arc.setAttribute("r", "14");
  arc.setAttribute("pathLength", "100");
  dial.append(arc);
  const seconds = element("span");
  timer.append(dial, seconds);
  let isPending = false;
  const update = async (): Promise<void> => {
    if (isPending) return;
    isPending = true;
    try {
      const { code, expiresInSecs, periodSecs } = await ask("code", { setup });
      if (signal.aborted) return;
      const middle = Math.ceil(code.length / 2);
      digits.textContent = `${code.slice(0, middle)} ${code.slice(middle)}`;
      seconds.textContent = String(expiresInSecs);
      timer.toggleAttribute("data-long", periodSecs >= 100);
      timer.title = `${expiresInSecs}s remaining`;
      timer.setAttribute("aria-label", timer.title);
      arc.setAttribute("stroke-dashoffset", String(100 - (100 * expiresInSecs) / periodSecs));
    } finally {
      isPending = false;
    }
  };
  const show = (): void => {
    update().catch((error: unknown) => {
      digits.className = "problem";
      digits.textContent = messageOf(error);
      timer.hidden = true;
      copyCode.hidden = true;
      clearInterval(ticking);
    });
  };
  const copyCode = copyButton("one-time code", async () => (await ask("code", { setup })).code);
  const ticking = setInterval(show, CODE_CHECK_MS);
  signal.addEventListener("abort", () => clearInterval(ticking), { once: true });
  show();
  return row("code", "One-time code", element("span", { class: "value code-value" }, digits, timer), copyCode);
};

const siteRow = (url: string): HTMLElement => {
  const address = url.includes("://") ? url : `https://${url}`;
  const isWeb = URL.canParse(address) && ["https:", "http:"].includes(new URL(address).protocol);
  const text = isWeb
    ? element("a", { class: "value", href: address, target: "_blank", rel: "noopener noreferrer" }, url, icon("external"))
    : element("span", { class: "value" }, url);
  return row(
    "site",
    "Site",
    text,
    copyButton("site", () => url)
  );
};

const downloadAttachment = async (attachment: AttachmentMeta): Promise<void> => {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let startIndex = 0;
  let totalChunks = 1;
  while (startIndex < totalChunks) {
    const batch = await ask("downloadAttachmentBatch", {
      id: attachment.id,
      key: attachment.key,
      startIndex,
      count: 16,
    });
    totalChunks = batch.totalChunks;
    parts.push(base64ToBytes(batch.dataBase64));
    startIndex += 16;
  }
  const file = new Blob(parts, { type: attachment.mime || "application/octet-stream" });
  for (const part of parts) part.fill(0);
  await Promise.resolve(saveFile(attachment.name, file));
};

const attachmentRow = (attachment: AttachmentMeta): HTMLElement =>
  row(
    "paperclip",
    "Attachment",
    element("span", { class: "value" }, `${attachment.name} (${formatBytes(attachment.size)})`),
    iconButton("download", `Download ${attachment.name}`, () => downloadAttachment(attachment))
  );

const passkeyRow = (passkey: PasskeyCredential): HTMLElement => {
  const account = passkey.userName || passkey.userDisplayName;
  const label = account === "" ? passkey.rpId : `${passkey.rpId} (${account})`;
  return row("password", "Passkey", element("span", { class: "value" }, label));
};

const fields = (data: EntryData, signal: AbortSignal, tag?: DetailActions["tag"]): HTMLElement[] => {
  const login = [
    ...(data.username === "" ? [] : [plainRow("user", "Username", data.username)]),
    ...(data.password === "" ? [] : [hiddenRow("password", "Password", data.password)]),
    ...data.passkeys.map(passkeyRow),
    ...(data.otp === "" ? [] : [codeRow(data.otp, signal)]),
    ...data.urls.map(siteRow),
  ];
  const extra = data.custom.map((custom) => (custom.isHidden ? hiddenRow : plainRow)("field", custom.name, custom.value));
  const tags = [...new Set(data.tags)]
    .filter((name) => name.trim())
    .map((name) => (tag === undefined ? element("span", {}, name) : textButton(name, () => tag(name), { class: "tag", title: `Filter by ${name}` })));
  if (data.notes) extra.push(row("note", "Notes", element("pre", { class: "value notes" }, data.notes)));
  if (tags.length) extra.push(row("tag", "Tags", element("span", { class: "tags" }, ...tags)));
  for (const attachment of data.attachments) extra.push(attachmentRow(attachment));
  return [login, extra].filter((group) => group.length > 0).map((group) => element("dl", { class: "fields" }, ...group));
};

const when = (timeMs: number): string => new Date(timeMs).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

const historyOf = (id: string, entry: Entry, actions: DetailActions): HTMLElement[] => {
  if (entry.history.length === 0) return [];
  const versions = entry.history.toReversed().map((past) => {
    const restore =
      actions.edit === undefined
        ? undefined
        : textButton("Restore", async () => {
            if (!(await confirmChoice("Restore this version?", "The current version stays in the history.", "Restore"))) return;
            if (actions.vaultId === undefined) await ask("saveEntry", { id, data: past.data, group: entry.group });
            else await ask("saveSharedEntry", { vaultId: actions.vaultId, id, data: past.data, group: entry.group });
            await actions.changed();
          });
    const heading = element("summary", {}, when(past.modifiedAtMs));
    const version = element("details", { name: "version" }, heading);
    let preview: AbortController | undefined;
    version.addEventListener("toggle", () => {
      preview?.abort();
      version.replaceChildren(heading);
      if (!version.open || actions.signal.aborted) return;
      preview = new AbortController();
      const signal = AbortSignal.any([actions.signal, preview.signal]);
      version.append(element("h3", {}, past.data.title || "Untitled"), ...fields(past.data, signal), ...(restore ? [restore] : []));
    });
    return version;
  });
  const heading = element("summary", {}, icon("history"), `Earlier versions (${entry.history.length})`);
  const history = element("details", { class: "history" }, heading);
  history.addEventListener("toggle", () => {
    if (history.open) history.append(...versions);
    else {
      for (const version of versions) version.open = false;
      history.replaceChildren(heading);
    }
  });
  return [history];
};

export const entryDetails = (id: string, entry: Entry, actions: DetailActions): HTMLElement => {
  const remove =
    actions.edit === undefined
      ? undefined
      : iconButton("trash", "Delete", async () => {
          if (!(await confirmChoice(`Delete ${entry.data.title || "this entry"}?`, "It's removed from all your devices.", "Delete"))) return;
          if (actions.vaultId === undefined) await ask("remove", { id });
          else await ask("removeShared", { vaultId: actions.vaultId, id });
          await actions.changed();
        });
  const edit = actions.edit === undefined ? undefined : textButton("Edit", actions.edit, { class: "edit", "aria-keyshortcuts": "F2", title: "Edit (F2)" });
  edit?.prepend(icon("edit"));
  const { group, fill, autoType } = actions;
  const buttons = element(
    "div",
    { class: "entry-tools" },
    ...(fill ? [textButton("Fill", fill, { class: "primary" })] : []),
    ...(autoType ? [textButton("Auto-type", autoType, { class: "primary", title: "Type into the previous window (Ctrl+Alt+A)" })] : []),
    ...(edit ? [edit] : [])
  );
  const location = group ? [element("p", { class: "location", title: group }, icon("folder"), element("span", {}, group))] : [];
  const name = element("div", { class: "entry-name" }, element("h2", {}, entry.data.title || "Untitled"), ...location);
  const heading = element("header", { class: "entry-heading" }, entryMark(entry.data), name, buttons);
  const changed = element("div", { class: "changed" }, element("span", {}, `Changed ${when(entry.modifiedAtMs)}`), ...(remove ? [remove] : []));
  return element(
    "article",
    { class: "entry" },
    heading,
    ...fields(entry.data, actions.signal, actions.tag),
    element("footer", { class: "entry-footer" }, ...historyOf(id, entry, actions), changed)
  );
};
