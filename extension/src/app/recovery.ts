import { saveFile } from "#platform/page";
import { runKeyJob } from "../keys/client.ts";
import type { Credentials } from "../keys/jobs.ts";
import { normalizeServer } from "../shared/server.ts";
import { element, messageOf, textButton } from "./dom.ts";
import { icon } from "./icons.ts";

type Recovery = Pick<Credentials, "server" | "username" | "secretKey">;
const MAX_SHEET_BYTES = 8192;

export const saveRecovery = (server: string, username: string, secretKey: string): HTMLButtonElement =>
  textButton("Save recovery sheet", () => {
    const text = [
      "Keepsake recovery sheet",
      "",
      `Server: ${server}`,
      `Username: ${username}`,
      `Secret Key: ${secretKey}`,
      "",
      "You need this key, your server password and your master password to sign in on a new device.",
      "Nobody can recover the vault without it. Print this or keep it somewhere safe, then delete the file.",
      "",
    ].join("\n");
    return saveFile("keepsake-recovery-sheet.txt", new Blob([text], { type: "text/plain" }));
  });

const readRecovery = async (file: File): Promise<Recovery> => {
  const invalid = new Error("Choose a Keepsake recovery sheet.");
  if (!file.size || file.size > MAX_SHEET_BYTES) throw invalid;
  const [title, space, host, account, key] = (await file.text()).split(/\r?\n/);
  if (
    title !== "Keepsake recovery sheet" ||
    space !== "" ||
    !host?.startsWith("Server: ") ||
    !account?.startsWith("Username: ") ||
    !key?.startsWith("Secret Key: ")
  )
    throw invalid;
  const server = host.slice("Server: ".length);
  const username = account.slice("Username: ".length).trim();
  if (!username || username.length > 64 || server.length > 2048 || normalizeServer(server) !== server) throw invalid;
  const secretKey = await runKeyJob("checkSecretKey", key.slice("Secret Key: ".length));
  return { server, username, secretKey };
};

export const recoveryPicker = (form: HTMLFormElement, fill: (sheet: Recovery) => void): HTMLElement => {
  const file = element("input", { type: "file", accept: ".txt,text/plain", hidden: true });
  const problem = element("p", { class: "problem", role: "alert" });
  const choose = textButton(
    "Use recovery sheet",
    () => {
      problem.textContent = "";
      file.click();
    },
    { class: "quiet" }
  );
  choose.prepend(icon("field"));
  file.addEventListener("change", () => {
    const selected = file.files?.[0];
    file.value = "";
    if (!selected || choose.disabled || form.querySelector("[type=submit]:disabled")) return;
    choose.disabled = true;
    form.inert = true;
    readRecovery(selected)
      .then((recovery) => {
        form.inert = false;
        if (form.isConnected) fill(recovery);
      })
      .catch((error: unknown) => {
        problem.textContent = messageOf(error);
      })
      .finally(() => {
        choose.disabled = false;
        form.inert = false;
      });
  });
  return element("div", { class: "recovery-picker" }, file, choose, problem);
};
