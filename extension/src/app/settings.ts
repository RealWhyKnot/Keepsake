import { device, disableHello, enableHello, helloStatus, readLocalKeePass, saveFile, writeLocalKeePass } from "#platform/page";
import { runKeyJob } from "../keys/client.ts";
import { base64ToBytes, base64UrlToBytes, bytesToBase64, bytesToBase64Url } from "../shared/bytes.ts";
import type { Device, VaultState } from "../shared/models.ts";
import { ask, copy } from "./api.ts";
import { saveRecovery } from "./recovery.ts";
import { type Child, clearSecret, confirmSignOut, element, field, form, messageOf, report, secretField, showDialog, tell, textButton } from "./dom.ts";

const LOCK_CHOICES = [1, 5, 10, 30, 60, 240];

const section = (title: string, ...children: Child[]): HTMLElement => element("section", {}, element("h3", {}, title), ...children);
const fold = (title: string, isOpen: boolean, ...children: Child[]): HTMLDetailsElement =>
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

const runPasswordStep = (step: string, body: string): Promise<string> => {
  if (step !== "startPasswordChange") return Promise.reject(new Error("Unexpected password step."));
  return ask("startPasswordChange", { body });
};

const changeServerPassword = (): HTMLElement => {
  const current = element("input", { type: "password", required: true, autocomplete: "off", "data-field": "current-server-password" });
  const next = newPassword();
  const repeated = newPassword();
  const revoke = element("input", { type: "checkbox", checked: true });
  const save = async (): Promise<void> => {
    if (next.value !== repeated.value) throw new Error("The two new server passwords don't match.");
    const info = await ask("rotationInfo");
    const finishBody = await runKeyJob(
      "changeServerPassword",
      {
        username: info.username,
        currentServerPassword: current.value,
        nextServerPassword: next.value,
        secretKey: info.secretKey,
        sessionId: info.sessionId,
        revokeOtherDevices: revoke.checked,
      },
      runPasswordStep
    );
    await ask("finishPasswordChange", { body: finishBody });
    for (const input of [current, next, repeated]) clearSecret(input);
    tell("Server password changed");
  };
  const revokeField = element("label", { class: "choice" }, revoke, "Sign out other devices");
  const fields = [
    secretField("Current server password", current),
    secretField("New server password", next),
    secretField("New server password again", repeated),
    revokeField,
  ];
  return fold("Change server password", false, form("Change server password", fields, save));
};

const replaceVaultKey = (state: VaultState, changed: () => Promise<void>): HTMLElement => {
  const currentServer = element("input", { type: "password", required: true, autocomplete: "off", "data-field": "rotate-current-server-password" });
  const nextServer = newPassword();
  const currentMaster = element("input", { type: "password", required: true, autocomplete: "off", "data-field": "rotate-current-master-password" });
  const nextMaster = newPassword();
  const savedCheck = element("input", { type: "checkbox", required: true });
  const keySlot = element("div", {});
  let generatedKey = "";
  const prepareKey = async (): Promise<void> => {
    if (generatedKey !== "") return;
    generatedKey = await runKeyJob("newSecretKey", undefined);
    if (!keySlot.isConnected) return;
    keySlot.replaceChildren(
      element("output", { class: "secret-key" }, generatedKey),
      element(
        "div",
        { class: "actions" },
        textButton("Copy", () => copy(generatedKey, "New Secret Key")),
        saveRecovery(state.server, state.username, generatedKey)
      )
    );
  };
  const rotate = async (): Promise<void> => {
    if (generatedKey === "") throw new Error("Generate and save your new Secret Key first.");
    const info = await ask("rotationInfo");
    const rotated = await runKeyJob(
      "rotateVault",
      {
        username: info.username,
        headers: info.headers,
        contents: info.contents,
        currentSecretKey: info.secretKey,
        currentMasterPassword: currentMaster.value,
        currentServerPassword: currentServer.value,
        newMasterPassword: nextMaster.value,
        newSecretKey: generatedKey,
        nextServerPassword: nextServer.value,
        sessionId: info.sessionId,
      },
      runPasswordStep
    );
    await ask("commitRotation", {
      header: rotated.header,
      key: rotated.key,
      secretKey: generatedKey,
      pushes: rotated.pushes,
      cached: rotated.cached,
      revokeOtherDevices: true,
      passwordChange: rotated.passwordChange,
    });
    if (disableHello !== undefined) await disableHello().catch(report);
    for (const input of [currentServer, nextServer, currentMaster, nextMaster]) clearSecret(input);
    savedCheck.checked = false;
    generatedKey = "";
    keySlot.replaceChildren();
    tell("Vault key replaced and other devices signed out");
    await changed();
  };
  const details = fold(
    "Replace vault key",
    false,
    element("p", { class: "muted" }, "Re-encrypts every item with a new key, replaces your Secret Key, and signs out other devices."),
    keySlot,
    form(
      "Replace vault key",
      [
        secretField("Current server password", currentServer),
        secretField("New server password", nextServer),
        secretField("Current master password", currentMaster),
        secretField("New master password", nextMaster),
        element("label", { class: "choice" }, savedCheck, "I saved the new Secret Key"),
      ],
      rotate
    )
  );
  details.addEventListener("toggle", () => {
    if (details.open) prepareKey().catch(report);
  });
  return details;
};

const windowsHello = (): HTMLElement | undefined => {
  if (helloStatus === undefined || enableHello === undefined || disableHello === undefined) return undefined;
  const checkStatus = helloStatus;
  const turnOn = enableHello;
  const turnOff = disableHello;
  const slot = element("div", { class: "field" });
  const render = async (): Promise<void> => {
    const status = await checkStatus();
    if (!slot.isConnected) return;
    if (!status.isAvailable) {
      slot.replaceChildren(
        element("span", { class: "field-label" }, "Windows Hello"),
        element("p", { class: "muted" }, "Set up a Windows Hello PIN, face, or fingerprint in Windows Settings to unlock with it.")
      );
      return;
    }
    const toggle = textButton(status.isEnabled ? "Disable Windows Hello" : "Enable Windows Hello", async () => {
      if (status.isEnabled) {
        await turnOff();
        tell("Windows Hello disabled");
      } else {
        await turnOn();
        tell("Windows Hello enabled");
      }
      await render();
    });
    slot.replaceChildren(
      element("span", { class: "field-label" }, "Windows Hello"),
      element("p", { class: "muted" }, status.isEnabled ? "Enabled for unlocking on this PC." : "Unlock Keepsake with your Windows PIN or biometrics."),
      element("div", { class: "actions" }, toggle)
    );
  };
  render().catch(report);
  return slot;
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
    if (disableHello !== undefined) await disableHello().catch(report);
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

const keepassApps = (state: VaultState, changed: () => Promise<void>): HTMLElement => {
  const statusBox = element("div", {});
  const passwordBox = element("div", {});
  const publishPassword = newPassword();
  const pullPassword = element("input", { type: "password", required: true, autocomplete: "off" });
  const pullOutcome = element("p", { role: "status" });

  const renderStatus = async (): Promise<void> => {
    try {
      const info = await ask("webdavStatus");
      if (!statusBox.isConnected) return;
      const webdavUrl = `${state.server}${info.path}`;
      const detail = info.enabled
        ? `WebDAV is on at ${webdavUrl} (username: ${info.username}).`
        : "Enable a separate WebDAV password for Strongbox, KeePassium, or KeePassDX.";
      const toggle = info.enabled
        ? textButton(
            "Turn off WebDAV",
            async () => {
              await ask("disableWebdav");
              passwordBox.replaceChildren();
              tell("KeePass WebDAV access turned off");
              await renderStatus();
            },
            { class: "danger" }
          )
        : textButton("Generate WebDAV password", async () => {
            const creds = await ask("enableWebdav");
            const fullUrl = `${state.server}${creds.path}`;
            passwordBox.replaceChildren(
              element("p", { class: "muted" }, `URL: ${fullUrl} \u00b7 Username: ${creds.username}`),
              element("output", { class: "secret-key" }, creds.password),
              element(
                "div",
                { class: "actions" },
                textButton("Copy URL", () => copy(fullUrl, "WebDAV URL")),
                textButton("Copy password", () => copy(creds.password, "WebDAV password"))
              )
            );
            tell("WebDAV password created");
            await renderStatus();
          });
      statusBox.replaceChildren(
        element("p", { class: "muted" }, detail),
        element("div", { class: "actions" }, toggle, ...(info.enabled ? [textButton("Copy URL", () => copy(webdavUrl, "WebDAV URL"))] : []))
      );
    } catch (error) {
      statusBox.replaceChildren(element("p", { class: "problem" }, messageOf(error)));
    }
  };

  const publish = async (): Promise<void> => {
    const contents = await ask("contents");
    const file = await runKeyJob("writeKeePass", { contents, password: publishPassword.value });
    await ask("publishKeePass", { dataBase64Url: bytesToBase64Url(file) });
    if (writeLocalKeePass !== undefined) await writeLocalKeePass(bytesToBase64(file));
    clearSecret(publishPassword);
    tell(writeLocalKeePass === undefined ? "Published encrypted KeePass copy" : "Published to server and Android KeePassDX");
    await renderStatus();
  };

  const pull = async (): Promise<void> => {
    let bytes: Uint8Array<ArrayBuffer>;
    if (readLocalKeePass !== undefined) {
      const local = await readLocalKeePass();
      if (local !== null) {
        bytes = base64ToBytes(local);
      } else {
        const fetched = await ask("fetchKeePass");
        bytes = base64UrlToBytes(fetched.data);
      }
    } else {
      const fetched = await ask("fetchKeePass");
      bytes = base64UrlToBytes(fetched.data);
    }
    const { items, report: imported } = await runKeyJob("readKeePass", { file: bytes, password: pullPassword.value });
    await ask("importItems", { items });
    clearSecret(pullPassword);
    pullOutcome.textContent = `Imported ${count(imported.entries, "entry", "entries")} from KeePass apps.`;
    await changed();
  };

  const details = fold(
    "Strongbox, KeePassium & KeePassDX",
    false,
    statusBox,
    passwordBox,
    form("Publish encrypted KeePass copy", [secretField("Password for the KeePass file", publishPassword)], publish),
    form("Pull changes from KeePass apps", [secretField("KeePass file password", pullPassword)], pull),
    pullOutcome
  );
  details.addEventListener("toggle", () => {
    if (details.open) renderStatus().catch(report);
  });
  return details;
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
  const files = section("KeePass files", importFile(part === "import", changed), exportFile(), keepassApps(state, changed));
  if (part === "import") {
    showDialog("Import from KeePass", files);
    return;
  }
  const account = section(
    "Account",
    element("p", { class: "muted" }, `${state.username} on ${new URL(state.server).host}`),
    secretKey(state),
    changePassword(),
    changeServerPassword(),
    replaceVaultKey(state, changed)
  );
  const support = element(
    "a",
    {
      class: "muted",
      href: "https://whyknot.dev/supporters",
      target: "_blank",
      rel: "noopener noreferrer",
      title: "After you support me on Patreon, you can choose to show your display name and tier on my sites.",
    },
    "Support"
  );
  const helloSection = windowsHello();
  const dialog = showDialog(
    "Settings",
    section("Security", autoLock(state), ...(helloSection === undefined ? [] : [helloSection])),
    account,
    devices(),
    files,
    element("div", { class: "actions" }, signOut, support)
  );
};
