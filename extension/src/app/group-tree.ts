import type { GroupSummary } from "../shared/models.ts";

export type PlacedGroup = GroupSummary & { depth: number };

export const placeGroups = (groups: GroupSummary[]): PlacedGroup[] => {
  const children = new Map(groups.map(({ id }) => [id, [] as GroupSummary[]]));
  const roots: GroupSummary[] = [];
  for (const group of groups) {
    const siblings = group.parent === null ? roots : (children.get(group.parent) ?? roots);
    siblings.push(group);
  }
  const placed: PlacedGroup[] = [];
  const seen = new Set<string>();
  const place = (root: GroupSummary): void => {
    const pending = [{ ...root, depth: 0 }];
    while (pending.length > 0) {
      const group = pending.pop();
      if (group === undefined || seen.has(group.id)) continue;
      seen.add(group.id);
      placed.push(group);
      for (const child of children.get(group.id)?.toReversed() ?? []) pending.push({ ...child, depth: group.depth + 1 });
    }
  };
  for (const group of roots) place(group);
  for (const group of groups) if (!seen.has(group.id)) place(group);
  return placed;
};

export const groupsInside = (groups: PlacedGroup[], id: string): Set<string> => {
  const start = groups.findIndex((group) => group.id === id);
  const top = groups[start];
  const inside = new Set([id]);
  if (top === undefined) return inside;
  for (const group of groups.slice(start + 1)) {
    if (group.depth <= top.depth) break;
    inside.add(group.id);
  }
  return inside;
};
