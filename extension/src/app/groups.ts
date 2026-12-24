import type { GroupSummary, SharedVaultInfo } from "../shared/models.ts";
import { ask } from "./api.ts";
import { confirmChoice, element, field, form, iconButton, report, showDialog, textButton } from "./dom.ts";
import { type EntryIndex, type Scope, scopeName } from "./entry-index.ts";
import { icon, type IconName } from "./icons.ts";

type GroupListOptions = {
  index: EntryIndex;
  selected: Scope;
  select: (scope: Scope) => Promise<void>;
  changed: () => Promise<void>;
  sharedVaults: SharedVaultInfo[];
  activeShared: string | undefined;
  canWrite: boolean;
  selectVault: (vaultId: string | undefined) => Promise<void>;
  createShared: () => void;
  manageShared: (vault: SharedVaultInfo) => void;
};

const editGroup = (group: GroupSummary | undefined, parent: string | null, activeShared: string | undefined, changed: () => Promise<void>): void => {
  const name = element("input", { type: "text", value: group?.name ?? "", required: true, autocomplete: "off" });
  const save = async (): Promise<void> => {
    if (!name.value.trim()) throw new Error("Enter a group name.");
    if (activeShared === undefined) {
      await ask("saveGroup", { id: group?.id ?? null, name: name.value.trim(), parent: group === undefined ? parent : group.parent });
    } else {
      await ask("saveSharedGroup", {
        vaultId: activeShared,
        id: group?.id ?? null,
        name: name.value.trim(),
        parent: group === undefined ? parent : group.parent,
      });
    }
    dialog.close();
    await changed();
  };
  const remove = async (): Promise<void> => {
    if (group === undefined) return;
    dialog.close();
    if (!(await confirmChoice(`Delete ${group.name}?`, "Its entries move to All entries.", "Delete group"))) return;
    if (activeShared === undefined) await ask("remove", { id: group.id });
    else await ask("removeShared", { vaultId: activeShared, id: group.id });
    await changed();
  };
  const extra = group === undefined ? [] : [textButton("Delete group", remove, { class: "subtle" })];
  const dialog = showDialog(group === undefined ? "New group" : "Edit group", form("Save", [field("Name", name)], save, ...extra));
};

export const groupList = ({
  index,
  selected,
  select,
  changed,
  sharedVaults,
  activeShared,
  canWrite,
  selectVault,
  createShared,
  manageShared,
}: GroupListOptions): HTMLElement => {
  const scopes: Scope[] = [];
  const picker = element("select", { class: "group-picker", "aria-label": "Filter entries" });
  const parent = selected.kind === "group" ? selected.id : null;
  const current = index.placed.find(({ id }) => id === parent);
  const add = (): HTMLButtonElement =>
    iconButton("newGroup", "New group", () => {
      editGroup(undefined, parent, activeShared, changed);
    });
  const edit = (group: GroupSummary): HTMLButtonElement =>
    iconButton("edit", `Edit ${group.name}`, () => {
      editGroup(group, null, activeShared, changed);
    });

  const item = (scope: Scope, glyph: IconName, count: number, depth = 0): HTMLElement => {
    const name = scopeName(index, scope);
    const isCurrent =
      scope.kind === selected.kind &&
      (scope.kind !== "group" || scope.id === parent) &&
      (scope.kind !== "tag" || (selected.kind === "tag" && selected.name === scope.name));
    const position = scopes.push(scope) - 1;
    const indent = Math.min(depth, 4);
    const prefix = scope.kind === "tag" ? "# " : "\u2003".repeat(indent);
    picker.append(element("option", { value: String(position), selected: isCurrent }, prefix + name));
    const choose = textButton("", () => select(scope), {
      class: "group",
      title: name,
      "data-depth": String(indent),
      role: "radio",
      tabindex: isCurrent ? "0" : "-1",
      "aria-checked": String(isCurrent),
      "aria-current": isCurrent ? "true" : undefined,
    });
    choose.append(icon(glyph), element("span", { class: "group-name" }, name));
    const controls = canWrite && isCurrent && scope.kind === "group" && current !== undefined ? [edit(current)] : [];
    if (controls.length === 0) choose.append(element("span", { class: "count" }, count.toLocaleString()));
    return element("li", {}, choose, ...controls);
  };

  const filters = element("ul", {}, item({ kind: "all" }, "entries", index.entries.length));
  if (index.codes > 0) filters.append(item({ kind: "codes" }, "timer", index.codes));
  const groups = index.placed.map(({ id, depth }) => item({ kind: "group", id }, parent === id ? "folderOpen" : "folder", index.byGroup.get(id) ?? 0, depth));
  const tags = [...index.tags].sort(([first], [second]) => first.localeCompare(second)).map(([name, count]) => item({ kind: "tag", name }, "tag", count));
  picker.addEventListener("change", () => {
    const next = scopes[picker.selectedIndex];
    if (next !== undefined) select(next).catch(report);
  });
  const compact = element(
    "div",
    { class: "compact-groups" },
    picker,
    ...(canWrite && current !== undefined ? [edit(current)] : []),
    ...(canWrite ? [add()] : [])
  );
  const heading = element("div", { class: "group-heading" }, element("h3", {}, "Groups"), ...(canWrite ? [add()] : []));
  const tree = element("section", {}, heading, element("ul", {}, ...groups));
  if (groups.length === 0 && canWrite) {
    const create = textButton("New group", () => editGroup(undefined, null, activeShared, changed), { class: "quiet" });
    create.prepend(icon("plus"));
    tree.replaceChildren(create);
  } else if (groups.length === 0) {
    tree.replaceChildren();
  }
  const tagged = tags.length === 0 ? [] : [element("section", {}, element("h3", { class: "group-heading" }, "Tags"), element("ul", {}, ...tags))];

  const addShared = iconButton("plus", "New shared vault", createShared);
  const personalButton = textButton("", () => selectVault(undefined), {
    class: "group",
    title: "Personal vault",
    "aria-current": activeShared === undefined ? "true" : undefined,
  });
  personalButton.append(icon("lock"), element("span", { class: "group-name" }, "Personal"));
  const vaultRows: HTMLElement[] = [
    ...(sharedVaults.length > 0 ? [element("li", {}, personalButton)] : []),
    ...sharedVaults.map((shared) => {
      const isActive = activeShared === shared.id;
      const choose = textButton("", () => selectVault(shared.id), {
        class: "group",
        title: shared.name,
        "aria-current": isActive ? "true" : undefined,
      });
      choose.append(icon("shared"), element("span", { class: "group-name" }, shared.name));
      const manage = iconButton("settings", `Manage ${shared.name}`, () => manageShared(shared));
      return element("li", {}, choose, manage);
    }),
  ];
  const sharedSection = element(
    "section",
    {},
    element("div", { class: "group-heading" }, element("h3", {}, "Shared"), addShared),
    ...(vaultRows.length > 0 ? [element("ul", {}, ...vaultRows)] : [])
  );

  const choices = element("div", { class: "scopes", role: "radiogroup", "aria-label": "Filter entries" }, filters, tree, ...tagged, sharedSection);
  choices.addEventListener("keydown", (event) => {
    if (!(event.target instanceof HTMLButtonElement) || !event.target.matches(".group")) return;
    const items = [...choices.querySelectorAll<HTMLButtonElement>(".group")];
    const currentIndex = items.indexOf(event.target);
    const isForward = event.key === "ArrowDown" || event.key === "ArrowRight";
    const isBackward = event.key === "ArrowUp" || event.key === "ArrowLeft";
    if (!isForward && !isBackward && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const position = event.key === "Home" ? 0 : event.key === "End" ? -1 : (currentIndex + (isForward ? 1 : -1)) % items.length;
    const next = items.at(position);
    next?.focus();
    next?.click();
  });
  return element("nav", { class: "groups", "aria-label": "Groups and tags" }, compact, choices);
};
