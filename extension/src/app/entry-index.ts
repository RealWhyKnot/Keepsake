import type { EntrySummary, GroupSummary } from "../shared/models.ts";
import { groupsInside, placeGroups } from "./group-tree.ts";

export type Scope = { kind: "all" } | { kind: "codes" } | { kind: "group"; id: string } | { kind: "tag"; name: string };
export type Order = "name" | "reverse" | "recent";

export const siteOf = (url: string | undefined): string => {
  if (!url) return "";
  const address = url.includes("://") ? url : `https://${url}`;
  return URL.canParse(address) ? new URL(address).hostname.replace(/^www\./, "") : url;
};

export const indexEntries = (items: EntrySummary[], groups: GroupSummary[]) => {
  const groupNames = new Map(groups.map(({ id, name }) => [id, name]));
  const entries = items.map((entry) => {
    const group = entry.group === null ? "" : groupNames.get(entry.group);
    const searchText = [entry.title, entry.username, group, ...entry.urls, ...entry.tags].join("\n").toLowerCase();
    return { ...entry, searchText };
  });
  const placed = placeGroups(groups);
  const byGroup = new Map<string, number>();
  const tags = new Map<string, number>();
  let codes = 0;
  for (const entry of entries) {
    if (entry.hasOtp) codes++;
    if (entry.group !== null) byGroup.set(entry.group, (byGroup.get(entry.group) ?? 0) + 1);
    for (const tag of new Set(entry.tags)) if (tag.trim()) tags.set(tag, (tags.get(tag) ?? 0) + 1);
  }
  for (const { id, parent, depth } of placed.toReversed()) {
    if (depth > 0 && parent !== null) byGroup.set(parent, (byGroup.get(parent) ?? 0) + (byGroup.get(id) ?? 0));
  }
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  return { entries, placed, groupNames, byId, byGroup, tags, codes };
};

export type EntryIndex = ReturnType<typeof indexEntries>;

export const scopeName = (index: EntryIndex, scope: Scope): string => {
  switch (scope.kind) {
    case "group":
      return index.groupNames.get(scope.id) ?? "All entries";
    case "tag":
      return scope.name;
    case "codes":
      return "One-time codes";
    case "all":
      return "All entries";
  }
};

const entriesIn = (index: EntryIndex, scope: Scope): EntryIndex["entries"] => {
  switch (scope.kind) {
    case "all":
      return index.entries;
    case "codes":
      return index.entries.filter(({ hasOtp }) => hasOtp);
    case "tag":
      return index.entries.filter(({ tags }) => tags.includes(scope.name));
    case "group": {
      const inside = groupsInside(index.placed, scope.id);
      return index.entries.filter(({ group }) => group !== null && inside.has(group));
    }
  }
};

export const searchTerms = (query: string): string[] => [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))];

export const searchEntries = (index: EntryIndex, scope: Scope, words: string[], order: Order): EntrySummary[] => {
  const entries = entriesIn(index, scope);
  const found = words.length === 0 ? entries : entries.filter(({ searchText }) => words.every((word) => searchText.includes(word)));
  if (order === "recent") return found.toSorted((first, second) => second.modifiedAtMs - first.modifiedAtMs);
  return order === "reverse" ? found.toReversed() : found;
};
