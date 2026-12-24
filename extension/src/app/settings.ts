import { device, saveFile } from "#platform/page";
import { runKeyJob } from "../keys/client.ts";
import type { Device, VaultState } from "../shared/models.ts";
import { ask, copy } from "./api.ts";
import { saveRecovery } from "./recovery.ts";
import { type Child, clearSecret, confirmSignOut, element, field, form, messageOf, report, secretField, showDialog, tell, textButton } from "./dom.ts";

const LOCK_CHOICES = [1, 5, 10, 30, 60, 240];

const section = (title: string, ...children: Child[]): HTMLElement => element("section", {}, element("h3", {}, title), ...children);
const fold = (title: string, isOpen: boolean, ...children: Child[]): HTMLElement =>
  element("details", { open: isOpen }, element("summary", {}, title), ...children);

const newPassword = (): HTMLInputElement => element("input", { type: "password", required: true, minlength: "12", autocomplete: "off" });

const count = (amount: number, one: string, many: string): string => `${amount} ${amount === 1 ? one : many}`;

const minutesText = (minutes: number): string =>
  minutes === 1 ? "1 minute" : minutes < 60 ? `${minutes} minutes` : minutes === 60 ? "1 hour" : `${minutes / 60} hours`;

const autoLock = (state: VaultState): HTMLElement => {
  const options = LOCK_CHOICES.map((minutes) =>
    element("option", { value: String(minutes), selected: minutes === state.autoLockMinutes }, minutesText(minutes))
  );
  const select = element("select", {}, ...options);
  select.addEventListener("change", () => {
    ask("autoLock", { minutes: Number(select.value) }).then(() => {
      tell("Saved");
    }, report);
  });
  return field("Lock after", select);
};

const deviceRow = (device: Device, refresh: () => Promise<void>): HTMLElement => {
  const seen = device.isCurrent ? "This device" : `Last used ${new Date(device.lastSeenAtMs).toLocaleDateString(undefined, { dateStyle: "medium" })}`;
  const detail = element("small", {}, seen);
  const actions = element("span", { class: "actions" });
  const remove = textButton("Sign out", () => {
    detail.textContent = "It stops syncing, but its saved copy still opens.";
    actions.replaceChildren(confirm, cancel);
    cancel.focus();
  });
  const confirm = textButton(
    "Sign out device",
    async () => {
      await ask("removeDevice", { id: device.id });
      await refresh();
    },
    { class: "danger" }
  );
  const cancel = textButton("Cancel", () => {
    detail.textContent = seen;
    actions.replaceChildren(remove);
    remove.focus();
  });
  if (!device.isCurrent) actions.append(remove);
  return element("li", {}, element("span", {}, device.name, detail), actions);
};

const devices = (): HTMLElement => {
  const list = element("ul", { class: "devices" }, element("li", {}, "Loading\u2026"));
  const refresh = async (): Promise<void> => {
    try {
      const found = await ask("devices");
      list.replaceChildren(...found.map((device) => deviceRow(device, refresh)));
    } catch (error) {
      list.replaceChildren(element("li", {}, element("span", { class: "problem" }, messageOf(error)), textButton("Try again", refresh)));
    }
  };
  refresh().catch(report);
  return section("Devices", list);
};

const changePassword = (): HTMLElement => {
  const old = element("input", { type: "password", required: true, autocomplete: "off", "data-field": "current-master-password" });
  const next = newPassword();
  const repeated = newPassword();
  const save = async (): Promise<void> => {
    if (next.value !== repeated.value) throw new Error("The two new passwords don't match.");
    const { headers, secretKey } = await ask("unlockInfo");
    const header = await runKeyJob("changeMasterPassword", { headers, secretKey, oldPassword: old.value, newPassword: next.value });
    await ask("replaceHeader", { header });
    for (const input of [old, next, repeated]) clearSecret(input);
    tell("Master password changed");
  };
  const fields = [secretField("Current master password", old), secretField("New master password", next), secretField("New master password again", repeated)];
  return fold("Change master password", false, form("Change password", fields, save));
};

const importFile = (isOpen: boolean, changed: () => Promise<void>): HTMLElement => {
  const file = element("input", { type: "file", accept: ".kdbx,.kdb", required: true });
  const password = element("input", { type: "password", autocomplete: "off" });
  const outcome = element("p", { role: "status" });
  const read = async (): Promise<void> => {
    const chosen = file.files?.[0];
    if (chosen === undefined) return;
    const { items, report: imported } = await runKeyJob("readKeePass", { file: new Uint8Array(await chosen.arrayBuffer()), password: password.value });
    await ask("importItems", { items });
    clearSecret(password);
    file.value = "";
    const skipped = [
      ...(imported.skippedAttachments === 0 ? [] : [`${count(imported.skippedAttachments, "attachment was", "attachments were")} left out.`]),
      ...(imported.skippedInRecycleBin === 0 ? [] : [`${count(imported.skippedInRecycleBin, "entry", "entries")} in the recycle bin left out.`]),
    ];
    outcome.textContent = [`Imported ${count(imported.entries, "entry", "entries")}.`, ...skipped].join(" ");
    await changed();
  };
  return fold("Import from KeePass", isOpen, form("Import", [field("KeePass file", file), secretField("File password", password)], read), outcome);
};

const exportFile = (): HTMLElement => {
  const password = newPassword();
  const save = async (): Promise<void> => {
    const contents = await ask("contents");
    const file = await runKeyJob("writeKeePass", { contents, password: password.value });
    if (!password.isConnected) return;
    await Promise.resolve(saveFile("keepsake.kdbx", new Blob([file], { type: "application/octet-stream" })));
    clearSecret(password);
  };
  return fold("Export to KeePass", false, form("Export", [secretField("Password for the file", password)], save));
};

const secretKey = (state: VaultState): HTMLElement => {
  const slot = element("div", {});
  const show = textButton(
    "Show Secret Key",
    async () => {
      if (slot.querySelector("output")) {
        slot.replaceChildren(show);
        show.textContent = "Show Secret Key";
        show.setAttribute("aria-expanded", "false");
        show.focus();
        return;
      }
      const info = await ask("unlockInfo");
      if (!slot.isConnected) return;
      show.textContent = "Hide Secret Key";
      show.setAttribute("aria-expanded", "true");
      slot.replaceChildren(
        element("output", { class: "secret-key" }, info.secretKey),
        element(
          "div",
          { class: "actions" },
          show,
          textButton("Copy", () => copy(info.secretKey, "Secret Key")),
          saveRecovery(state.server, state.username, info.secretKey)
        )
      );
      show.focus();
    },
    { "aria-expanded": "false" }
  );
  slot.append(show);
  return slot;
};

export type SettingsPart = "all" | "import";

export const openSettings = (state: VaultState, part: SettingsPart, changed: () => Promise<void>): void => {
  const signOut = textButton(
    `Sign out of this ${device}`,
    async () => {
      if (!(await confirmSignOut()) || !dialog.open) return;
      dialog.close();
      await ask("signOut");
      await changed();
    },
    { class: "danger" }
  );
  const files = section("KeePass files", importFile(part === "import", changed), exportFile());
  if (part === "import") {
    showDialog("Import from KeePass", files);
    return;
  }
  const account = section(
    "Account",
    element("p", { class: "muted" }, `${state.username} on ${new URL(state.server).host}`),
    secretKey(state),
    changePassword()
  );
  const dialog = showDialog("Settings", section("Security", autoLock(state)), account, devices(), files, signOut);
};
