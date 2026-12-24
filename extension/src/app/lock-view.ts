import { runKeyJob } from "../keys/client.ts";
import { ask } from "./api.ts";
import { authHeading, clearSecret, confirmSignOut, element, form, secretField, textButton } from "./dom.ts";

export const lockView = (username: string, refresh: () => Promise<void>): HTMLElement => {
  const password = element("input", { type: "password", autocomplete: "off", required: true });
  const unlock = async (): Promise<void> => {
    try {
      const { secretKey, headers } = await ask("unlockInfo");
      const unlocked = await runKeyJob("unlock", { headers, secretKey, masterPassword: password.value });
      try {
        await ask("unlock", unlocked);
      } finally {
        unlocked.key.fill(0);
      }
    } catch (error) {
      password.select();
      throw error;
    }
    clearSecret(password);
    await refresh();
  };
  const signOut = textButton(
    "Sign out",
    async () => {
      if (!(await confirmSignOut())) return;
      await ask("signOut");
      await refresh();
    },
    { class: "subtle" }
  );
  return element("main", { class: "centered" }, authHeading(`Unlock ${username}`), form("Unlock", [secretField("Master password", password)], unlock, signOut));
};
