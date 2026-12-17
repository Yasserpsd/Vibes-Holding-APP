/**
 * M365-17 «ملفاتي»: which shelf a form's file field belongs to, and the document such a field fills itself with
 * (owner, 2026-12-17: «ابلكيشن اوتوماتيك يملي الحاجات دي»). No React and no native import here, so
 * `scripts/m365-files-rules.test.mjs` loads it as it is — and checks it reads a label exactly as the server does
 * (`kindForLabel` in server/src/files/library.ts).
 */
export type ShelfKind = 'cr' | 'deck' | 'articles' | 'photo' | 'other';

/** 'other' = no shelf of its own: such a field never fills itself. */
export function kindForLabel(label: string): ShelfKind {
  const text = label.toLowerCase();
  if (/(ال)?سجل\s+(ال)?تجاري|commercial\s+regist/u.test(text)) return 'cr';
  if (/عقد\s+(ال)?ت[أا]سيس|articles\s+of\s+(association|incorporation)|memorandum\s+of\s+association/u.test(text)) return 'articles';
  if (/(ال)?عرض\s+(ال)?تقديمي|pitch|\bdeck\b|presentation/u.test(text)) return 'deck';
  if (/(ال)?صور[ةه]\s+(ال)?شخصي[ةه]|personal\s+(photo|picture)|profile\s+(photo|picture)/u.test(text)) return 'photo';
  return 'other';
}

/** The newest document on the field's own shelf (the list comes newest first), or null. */
export function fileForField<T extends { kind: string }>(files: readonly T[] | undefined, label: string): T | null {
  const kind = kindForLabel(label);
  if (kind === 'other' || !files) return null;
  return files.find((file) => file.kind === kind) ?? null;
}
