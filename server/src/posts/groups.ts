/**
 * M310 (owner, 2026-12-01: «اختار المستثمرين مثلا والمحايدين… و العضوية الشرفية»): a management message may go to
 * several groups at once. A group is a category, or «العضوية الشرفية» — the honorary members, who stay kept apart from
 * every other message (M232) and read only what names their group.
 */
export const AUDIENCE_GROUPS = ['neutral', 'entrepreneur', 'investor', 'honorary'] as const;
export type AudienceGroup = (typeof AUDIENCE_GROUPS)[number];
export const HONORARY_GROUP: AudienceGroup = 'honorary';

/** One category (older messages), several groups (M310), or null = any category. */
export type GroupSpec = string | readonly string[] | null;

/** The groups as a list; null = any category (never the honorary members). */
export function groupList(spec: GroupSpec | undefined): readonly string[] | null {
  if (spec == null) return null;
  return typeof spec === 'string' ? [spec] : spec;
}

/** Does the spec name the honorary members' group? */
export function namesHonorary(spec: GroupSpec | undefined): boolean {
  return groupList(spec)?.includes(HONORARY_GROUP) ?? false;
}

/**
 * Does an account belong to the groups? An honorary account fits only a spec that names their group (whatever its
 * category or payment state); any other account fits when its category is listed (null = any category).
 */
export function fitsGroups(spec: GroupSpec | undefined, who: { persona: unknown; honorary: boolean }): boolean {
  if (who.honorary) return namesHonorary(spec);
  const list = groupList(spec);
  return !list || list.includes(String(who.persona ?? ''));
}
