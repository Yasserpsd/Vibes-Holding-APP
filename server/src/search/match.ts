import { fold } from '../directory/service.js';

/**
 * M317 «بحث أقوى» (owner, 2026-12-01: «احيان بكتب كلام بيطلع حاجات انا مش عايزها خالص… لو كتبت كلمة غلط… يشوف اقرب
 * كلمة ويقدر يحدد بالظبط انا بدور علي ايه»). The first search (M302) looked for the typed letters ANYWHERE in a text,
 * so «مال» found every «أعمال» and a long description outweighed a title. Here a text is its WORDS:
 *  - a query word counts when it is a word of the text or the start of one — never a fragment in its middle
 *    (a fragment of four letters or more still counts, weakly, inside a TITLE word);
 *  - a hit in the title outweighs any number of hits in the description, a whole word outweighs a beginning;
 *  - Arabic words are compared without their article and one-letter prefixes («المشاريع», «والمشاريع» = «مشاريع»);
 *  - a word found nowhere is replaced by the closest word the texts really hold (one slip, two in a long word — a
 *    swapped pair counts as one), so a typing mistake still finds its target.
 * Nothing here calls a model; `assist.ts` is the separate last resort.
 */

const PREFIXES = ['وال', 'بال', 'كال', 'فال', 'لل', 'ال'];

/** A folded word without the Arabic article or a joined «و»: what two spellings of one word share. */
export function stem(word: string): string {
  for (const prefix of PREFIXES) if (word.startsWith(prefix) && word.length - prefix.length >= 3) return word.slice(prefix.length);
  if (word.startsWith('و') && word.length >= 5) return word.slice(1);
  return word;
}

/** The words of a text, folded and stemmed; signs and punctuation separate them. */
export function wordsOf(...parts: (string | null | undefined)[]): string[] {
  return fold(parts.filter(Boolean).join(' ').replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' '))
    .split(' ')
    .filter(Boolean)
    .map(stem);
}

/**
 * Words a member types AROUND what he looks for («عايز اعمل بودكاست», «كيف احجز قاعة»): they name nothing, and the
 * spelling repair must never turn them into some other word (seen on the live data: «عايز» became «عايد»).
 * Folded spellings. A query made of these alone is searched as typed («علي» is also a name).
 * Owner, 2026-12-02: «معظم سيرش هيكون سعودي اصلا مش مصري» — the Saudi and Gulf words lead the list (أبغى، أبي، ودّي،
 * وش، ايش، وين، ليش، حاب، عشان، أسوّي…); the Egyptian ones stay beside them.
 */
const FILLER = new Set(
  `ابغي ابغا ابي ابا نبغي نبغا نبي تبغي يبغي ودي ودنا حاب حابه حابين احتاج نحتاج محتاج محتاجه محتاجين وش ايش شنو شلون كيف
  وين وينه وينها متي ليش ليه عشان علشان حق حقي حقتي تبع تبعي ترا مره سمحت فضلك عندك عندكم لديكم فيه هنا اسوي اسويه نسوي
  اشوف احصل القي الاقي ادور ابحث اعرف
  عايز عاوز عايزه عاوزه اريد بدي نفسي حابب ازاي فين ايه هل لو
  انا انت احنا نحن اللي الي التي الذي هذا هذه ده دي في من علي عن مع او ثم بس يعني ممكن عندي عندنا لي لك يا ان انه كان
  اعمل
  i want need how the a an to for of in on with is are my me please looking find do make`.split(/\s+/).filter(Boolean),
);

/** The typed words without the filler ones — unless nothing else was typed. */
export function telling(words: string[]): string[] {
  const kept = words.filter((word) => !FILLER.has(word));
  return kept.length ? kept : words;
}

export type Indexed = { title: string[]; rest: string[] };

/** How well one query word is found in a text; 0 = not at all. */
export function scoreWord(doc: Indexed, word: string): number {
  let best = 0;
  for (const token of doc.title) {
    if (token === word) return 10;
    if (word.length >= 2 && token.startsWith(word)) best = Math.max(best, 6);
    else if (word.length >= 4 && token.includes(word)) best = Math.max(best, 1.5);
  }
  if (best >= 6) return best;
  for (const token of doc.rest) {
    if (token === word) return Math.max(best, 4);
    if (word.length >= 3 && token.startsWith(word)) best = Math.max(best, 2);
  }
  return best;
}

/** `all`: every word must be found (the typed query); `any`: the sum of what is found (the assistant's keywords). */
export function score(doc: Indexed, words: string[], mode: 'all' | 'any' = 'all'): number {
  let total = 0;
  for (const word of words) {
    const found = scoreWord(doc, word);
    if (!found && mode === 'all') return 0;
    total += found;
  }
  return total;
}

/** Edit distance where a swapped pair of neighbours is one slip; stops caring above `limit`. */
export function slips(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  const rows = a.length + 1;
  const cols = b.length + 1;
  const table: number[][] = Array.from({ length: rows }, (_, i) => Array.from({ length: cols }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i < rows; i += 1) {
    let least = limit + 1;
    for (let j = 1; j < cols; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min((table[i - 1]?.[j] ?? 0) + 1, (table[i]?.[j - 1] ?? 0) + 1, (table[i - 1]?.[j - 1] ?? 0) + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, (table[i - 2]?.[j - 2] ?? 0) + 1);
      (table[i] as number[])[j] = value;
      least = Math.min(least, value);
    }
    if (least > limit) return limit + 1;
  }
  return table[rows - 1]?.[cols - 1] ?? limit + 1;
}

/**
 * The word the texts hold that is closest to a mistyped one: within one slip for a word of four to seven letters,
 * two for a longer one that keeps its first letter; a word of three letters or fewer is never guessed. Among equals the word seen most (a
 * title counts three times) wins. `null` = nothing close.
 */
export function nearest(word: string, vocabulary: Map<string, number>): string | null {
  if (word.length < 4) return null;
  const limit = word.length >= 8 ? 2 : 1;
  // Among equals a word the typed one BEGINS with wins first («عقارت» → «عقار», whose search also finds «عقارات»
  // and «عقاري»), then the word seen most.
  let best: { word: string; distance: number; stem: boolean; weight: number } | null = null;
  for (const [candidate, weight] of vocabulary) {
    if (candidate.length < 3 || candidate === word) continue;
    const distance = slips(word, candidate, limit);
    // Two slips are accepted only when the word still starts as typed: «سيارات» must not turn into «عقارات».
    if (distance > limit || (distance === 2 && candidate[0] !== word[0])) continue;
    const opens = word.startsWith(candidate);
    if (!best || distance < best.distance || (distance === best.distance && (Number(opens) > Number(best.stem) || (opens === best.stem && weight > best.weight)))) best = { word: candidate, distance, stem: opens, weight };
  }
  return best?.word ?? null;
}
