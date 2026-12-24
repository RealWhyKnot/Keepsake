import { helloStatus, unlockWithHello } from "#platform/page";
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
  const helloSlot = element("div", { class: "actions" });
  const view = element(
    "main",
    { class: "centered" },
    authHeading(`Unlock ${username}`),
    helloSlot,
    form("Unlock", [secretField("Master password", password)], unlock, signOut)
  );
  if (helloStatus !== undefined && unlockWithHello !== undefined) {
    const runHello = unlockWithHello;
    helloStatus()
      .then((status) => {
        if (!view.isConnected || !status.isEnabled) return;
        const button = textButton(
          "Unlock with Windows Hello",
          async () => {
            await runHello();
            await refresh();
          },
          { class: "primary" }
        );
        helloSlot.replaceChildren(button);
      })
      .catch((error: unknown) => {
        console.debug("checking Windows Hello failed", error);
      });
  }
  return view;
};
