import type { SharedRole, SharedVaultInfo, UserKeyInfo } from "../shared/models.ts";
import { ask, copy } from "./api.ts";
import { confirmChoice, element, field, form, iconButton, messageOf, report, showDialog, tell, textButton } from "./dom.ts";

export const openCreateSharedVault = (changed: (vaultId?: string) => Promise<void>): void => {
  const name = element("input", { type: "text", required: true, maxlength: "128", autocomplete: "off" });
  const save = async (): Promise<void> => {
    const trimmed = name.value.trim();
    if (trimmed === "") throw new Error("Enter a vault name.");
    const { vaultId } = await ask("createSharedVault", { name: trimmed });
    dialog.close();
    tell(`Created ${trimmed}`);
    await changed(vaultId);
  };
  const dialog = showDialog("New shared vault", form("Create vault", [field("Vault name", name)], save));
};

const memberRow = (
  vault: SharedVaultInfo,
  member: SharedVaultInfo["members"][number],
  currentUsername: string,
  onChanged: () => Promise<void>
): HTMLElement => {
  const detail = element("small", {}, `${member.role} \u00b7 ${member.fingerprint}`);
  const actions = element("span", { class: "actions" });
  const isOwner = vault.role === "owner";
  const isSelf = member.username === currentUsername;
  if (isOwner && !isSelf) {
    actions.append(
      textButton(
        "Remove",
        async () => {
          const isConfirmed = await confirmChoice(
            `Remove ${member.username}?`,
            "This replaces the shared vault key so they can't read future changes.",
            "Remove member"
          );
          if (!isConfirmed) return;
          await ask("removeSharedMember", { vaultId: vault.id, username: member.username });
          tell(`Removed ${member.username} and rotated the vault key`);
          await onChanged();
        },
        { class: "danger" }
      )
    );
  }
  return element("li", {}, element("span", {}, member.username, detail), actions);
};

export const openManageSharedVault = (
  initialVault: SharedVaultInfo,
  currentUsername: string,
  changed: () => Promise<void>
): void => {
  let vault = initialVault;
  const memberList = element("ul", { class: "devices" });
  const selfSlot = element("p", { class: "muted" });
  ask("ownFingerprint")
    .then((fingerprint) => {
      if (!selfSlot.isConnected) return;
      selfSlot.replaceChildren(
        element("span", {}, `Your safety number: ${fingerprint} `),
        iconButton("copy", "Copy safety number", () => copy(fingerprint, "Safety number"))
      );
    })
    .catch(report);

  const reloadMembers = async (): Promise<void> => {
    await changed();
    const all = await ask("sharedVaults");
    const updated = all.find((candidate) => candidate.id === vault.id);
    if (updated === undefined) {
      dialog.close();
      return;
    }
    vault = updated;
    renderMembers();
  };

  const renderMembers = (): void => {
    memberList.replaceChildren(...vault.members.map((member) => memberRow(vault, member, currentUsername, reloadMembers)));
  };
  renderMembers();

  const sections: HTMLElement[] = [element("section", {}, element("h3", {}, "Members"), selfSlot, memberList)];

  if (vault.role === "owner") {
    const usernameInput = element("input", { type: "text", required: true, autocomplete: "off", spellcheck: "false" });
    const roleSelect = element(
      "select",
      {},
      element("option", { value: "editor", selected: true }, "Editor (read and write)"),
      element("option", { value: "viewer" }, "Viewer (read only)")
    );
    const verifiedSlot = element("p", { class: "muted", role: "status" });
    let lookedUp: UserKeyInfo | undefined;
    const lookupButton = textButton("Verify user", async () => {
      verifiedSlot.textContent = "";
      lookedUp = undefined;
      try {
        lookedUp = await ask("lookupUser", { username: usernameInput.value });
        verifiedSlot.textContent = `Safety number for ${lookedUp.username}: ${lookedUp.fingerprint}`;
      } catch (error) {
        verifiedSlot.textContent = messageOf(error);
      }
    });
    const invite = async (): Promise<void> => {
      const target = usernameInput.value.trim().toLowerCase();
      if (target === "") throw new Error("Enter a username.");
      const role: SharedRole = roleSelect.value === "viewer" ? "viewer" : "editor";
      await ask("addSharedMember", { vaultId: vault.id, username: target, role });
      usernameInput.value = "";
      verifiedSlot.textContent = "";
      lookedUp = undefined;
      tell(`Shared with ${target}`);
      await reloadMembers();
    };
    sections.push(
      element(
        "section",
        {},
        element("h3", {}, "Add member"),
        form("Share vault", [field("Username", usernameInput), lookupButton, verifiedSlot, field("Access", roleSelect)], invite)
      )
    );
  }

  const isSoleOwner = vault.role === "owner" && vault.members.filter((member) => member.role === "owner").length === 1;
  const leaveLabel = isSoleOwner ? "Delete shared vault" : "Leave shared vault";
  const leave = textButton(
    leaveLabel,
    async () => {
      const detail = isSoleOwner
        ? "Deletes this shared vault and its items for every member."
        : "Removes your access to this shared vault.";
      if (!(await confirmChoice(`${leaveLabel}?`, detail, leaveLabel)) || !dialog.open) return;
      dialog.close();
      await ask("leaveSharedVault", { vaultId: vault.id });
      tell(isSoleOwner ? "Shared vault deleted" : "Left shared vault");
      await changed();
    },
    { class: "danger" }
  );

  const dialog = showDialog(vault.name, ...sections, leave);
};
