import { allowServer, deviceName } from "#platform/page";
import { runKeyJob } from "../keys/client.ts";
import type { Credentials } from "../keys/jobs.ts";
import { normalizeServer } from "../shared/server.ts";
import { ask, copy } from "./api.ts";
import { authHeading, type Child, clearSecret, element, field, form, secretField, textButton } from "./dom.ts";
import { recoveryPicker, saveRecovery } from "./recovery.ts";

const input = (type: string, attributes: Record<string, string | boolean> = {}): HTMLInputElement =>
  element("input", { type, required: true, spellcheck: "false", autocapitalize: "none", ...attributes });

export const setupView = (refresh: () => Promise<void>): HTMLElement => {
  const node = element("main", { class: "centered" });

  const open = async (opened: { account: Parameters<typeof ask<"open">>[1]["account"]; key: number[] }): Promise<void> => {
    try {
      await ask("open", opened);
    } finally {
      opened.key.fill(0);
    }
    await refresh();
  };

  const show = (title: string, ...children: Child[]): void => {
    node.replaceChildren(authHeading(title), ...children);
    if (!matchMedia("(pointer: coarse)").matches) queueMicrotask(() => node.querySelector<HTMLInputElement>("form input:not([hidden])")?.focus());
  };

  const showSecretKey = (invite: string, credentials: Credentials): void => {
    const { server, username, secretKey } = credentials;
    const saved = input("checkbox");
    const sheet = saveRecovery(server, username, secretKey);
    const create = form(
      "Create vault",
      [element("label", { class: "choice" }, saved, "I saved it somewhere safe")],
      async () => {
        await open(await runKeyJob("createAccount", { invite, credentials }));
      },
      textButton("Back", showCreate, { class: "quiet", "data-setup-back": true })
    );
    show(
      "Save your Secret Key",
      element("p", {}, "Each new device needs this key. If you lose it and all your devices, nobody can open the vault."),
      element("output", { class: "secret-key" }, secretKey),
      element(
        "div",
        { class: "actions" },
        sheet,
        textButton("Copy", () => copy(secretKey, "Secret Key"))
      ),
      create
    );
  };

  const showCreate = (): void => {
    const server = input("text", { placeholder: "https://vault.example.com", inputmode: "url" });
    const invite = input("text", { autocomplete: "off" });
    const username = input("text", { autocomplete: "username", maxlength: "64" });
    const serverPassword = input("password", { autocomplete: "off", minlength: "12" });
    const masterPassword = input("password", { autocomplete: "off", minlength: "12" });
    const repeated = input("password", { autocomplete: "off", minlength: "12" });
    const next = async (): Promise<void> => {
      const address = normalizeServer(server.value);
      if (masterPassword.value !== repeated.value) throw new Error("The two master passwords don't match.");
      await allowServer(address);
      await runKeyJob("checkPasswords", { serverPassword: serverPassword.value, masterPassword: masterPassword.value });
      const credentials: Credentials = {
        server: address,
        username: username.value,
        serverPassword: serverPassword.value,
        masterPassword: masterPassword.value,
        secretKey: await runKeyJob("newSecretKey", undefined),
        deviceName: deviceName(),
      };
      const inviteCode = invite.value;
      for (const secret of [invite, serverPassword, masterPassword, repeated]) clearSecret(secret);
      showSecretKey(inviteCode, credentials);
    };
    const fields = [
      field("Server address", server),
      field("Invite code", invite, element("small", {}, "From whoever runs the server")),
      field("Username", username),
      secretField("Server password", serverPassword, element("small", {}, "Lets a device download the encrypted vault")),
      secretField("Master password", masterPassword, element("small", {}, "At least 12 characters")),
      secretField("Master password again", repeated, element("small", {}, "You can’t reset this password")),
    ];
    const create = form("Next", fields, next, textButton("Sign in instead", showSignIn, { class: "quiet", "data-setup-back": true }));
    create.className = "credentials";
    show("Create an account", create);
  };

  const showSignIn = (): void => {
    const server = input("text", { placeholder: "https://vault.example.com", inputmode: "url" });
    const username = input("text", { autocomplete: "username", maxlength: "64" });
    const serverPassword = input("password", { autocomplete: "off" });
    const secretKey = input("password", { autocomplete: "off", placeholder: "KS1-" });
    const masterPassword = input("password", { autocomplete: "off" });
    const signIn = async (): Promise<void> => {
      const address = normalizeServer(server.value);
      await allowServer(address);
      await open(
        await runKeyJob("signIn", {
          server: address,
          username: username.value,
          serverPassword: serverPassword.value,
          masterPassword: masterPassword.value,
          secretKey: secretKey.value,
          deviceName: deviceName(),
        })
      );
      for (const secret of [serverPassword, secretKey, masterPassword]) clearSecret(secret);
    };
    const fields = [
      field("Server address", server),
      field("Username", username),
      secretField("Server password", serverPassword),
      secretField("Secret Key", secretKey, element("small", {}, "On your recovery sheet or in Settings")),
      secretField("Master password", masterPassword, element("small", {}, "Opens your vault on this device")),
    ];
    const login = form("Sign in", fields, signIn, textButton("Create an account", showCreate, { class: "quiet" }));
    login.className = "credentials sign-in";
    const picker = recoveryPicker(login, (sheet) => {
      if (server.value.trim() && normalizeServer(server.value) !== sheet.server) throw new Error("This sheet is for a different server.");
      if (username.value.trim() && username.value.trim().toLowerCase() !== sheet.username.toLowerCase()) throw new Error("This sheet is for another account.");
      for (const secret of [secretKey, serverPassword, masterPassword]) clearSecret(secret);
      server.value = sheet.server;
      username.value = sheet.username;
      secretKey.value = sheet.secretKey;
      serverPassword.focus();
    });
    show("Sign in to Keepsake", picker, login);
  };

  showSignIn();
  return node;
};
