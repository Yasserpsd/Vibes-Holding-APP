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

/**
 * M365-7 «بحث يتحمّل الأخطاء»: `fold` (shared with the directory) plus what a search must also forgive. Arabic-Indic
 * and Persian digits become Latin ones FIRST — `fold`'s mark range (U+064B–U+0670) holds ٠–٩ and used to wipe them, so
 * «مشروع ١٢» found nothing. Then: Latin accents («café» = «cafe»), Persian/Urdu letters a phone keyboard may give
 * (ک ی ۀ گ پ چ ڤ ژ), and a hamza standing alone («انشاء» = «انشا»; ؤ/ئ already fold to و/ي through NFKD).
 */
const EASTERN_DIGITS = /[٠-٩۰-۹]/g;
const PERSIAN: Record<string, string> = { 'ک': 'ك', 'ی': 'ي', 'ې': 'ي', 'ۍ': 'ي', 'ە': 'ه', 'ھ': 'ه', 'گ': 'ك', 'پ': 'ب', 'چ': 'ج', 'ڤ': 'ف', 'ژ': 'ز' };
export function normalize(text: string): string {
  const digits = text.replace(EASTERN_DIGITS, (digit) => String(digit.charCodeAt(0) - (digit.charCodeAt(0) >= 0x06f0 ? 0x06f0 : 0x0660)));
  return fold(digits)
    .replace(/[̀-ͯ]/g, '')
    .replace(/[کیېۍەھگپچڤژ]/g, (letter) => PERSIAN[letter] ?? letter)
    .replace(/ء/g, '');
}

/** The words of a text, folded and stemmed; signs and punctuation separate them. */
export function wordsOf(...parts: (string | null | undefined)[]): string[] {
  return normalize(parts.filter(Boolean).join(' ').replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' '))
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

/**
 * M365-7: one ending dropped, so two forms of a word meet — «عقارات»/«عقار»/«عقارية», «عيادة»/«عيادات», «مشروعي»/«مشروع»,
 * «مستثمرين»/«مستثمر», «clinics»/«clinic». At most one ending; what is left keeps three letters (four for ي/ك, so
 * «شريك» stays «شريك»). Longest ending first.
 */
const ENDINGS: [string, number][] = [['يه', 3], ['ات', 3], ['ين', 3], ['ون', 3], ['ها', 3], ['هم', 3], ['نا', 3], ['ه', 3], ['ي', 4], ['ك', 4]];
const roots = new Map<string, string>();
export function rootOf(word: string): string {
  const known = roots.get(word);
  if (known !== undefined) return known;
  let root = word;
  if (/^[a-z]/.test(word)) {
    if (word.length >= 4 && word.endsWith('s') && !word.endsWith('ss')) root = word.slice(0, -1);
  } else {
    for (const [ending, keep] of ENDINGS) {
      if (word.endsWith(ending) && word.length - ending.length >= keep) {
        root = word.slice(0, -ending.length);
        break;
      }
    }
  }
  if (roots.size > 50_000) roots.clear();
  roots.set(word, root);
  return root;
}

/**
 * How well one query word is found in a text; 0 = not at all. Title: whole word 10, beginning 6, another form of it
 * 5 (M365-7), a fragment inside a word 1.5. Description: whole word 4, another form 3, beginning 2.
 */
export function scoreWord(doc: Indexed, word: string): number {
  const root = rootOf(word);
  let best = 0;
  for (const token of doc.title) {
    if (token === word) return 10;
    if (word.length >= 2 && token.startsWith(word)) best = Math.max(best, 6);
    else if (word.length >= 3 && rootOf(token) === root) best = Math.max(best, 5);
    else if (word.length >= 4 && token.includes(word)) best = Math.max(best, 1.5);
  }
  if (best >= 6) return best;
  for (const token of doc.rest) {
    if (token === word) return Math.max(best, 4);
    if (word.length >= 3 && token.startsWith(word)) best = Math.max(best, 2);
    else if (word.length >= 3 && rootOf(token) === root) best = Math.max(best, 3);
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
  // M365-7: a word is also compared by how it SOUNDS (`sound`): the letters a Saudi hand swaps (ض/ظ, ذ/ز, ث/س/ص, ط/ت,
  // ح/ه, ق/غ) and a doubled letter cost nothing there. A three-letter word, never guessed before, is now repaired by
  // such a sound-alike letter only («ظيف» → «ضيف»), never by a real slip.
  const heard = sound(word);
  if (word.length < 3 || heard.length < 3) return null;
  const short = word.length < 4;
  const limit = short ? 0 : word.length >= 8 ? 2 : 1;
  // Among equals a word the typed one BEGINS with wins first («عقارت» → «عقار», whose search also finds «عقارات»
  // and «عقاري»), then the closer spelling letter by letter, then the word seen most.
  let best: { word: string; distance: number; stem: boolean; letters: number; weight: number } | null = null;
  for (const [candidate, weight] of vocabulary) {
    if (candidate.length < 3 || candidate === word) continue;
    const letters = short ? limit + 1 : slips(word, candidate, limit);
    const echo = sound(candidate);
    const distance = Math.min(letters, slips(heard, echo, limit));
    // Two slips are accepted only when the word still starts as typed: «سيارات» must not turn into «عقارات».
    if (distance > limit || (distance === 2 && candidate[0] !== word[0] && echo[0] !== heard[0])) continue;
    const opens = word.startsWith(candidate);
    const better =
      !best ||
      distance < best.distance ||
      (distance === best.distance &&
        (Number(opens) > Number(best.stem) || (opens === best.stem && (letters < best.letters || (letters === best.letters && weight > best.weight)))));
    if (better) best = { word: candidate, distance, stem: opens, letters, weight };
  }
  return best?.word ?? null;
}

/** M365-7: letters that sound alike to a Saudi (or Egyptian) ear, and Latin letters often swapped, as one. */
const SOUNDS: Record<string, string> = { 'ض': 'ز', 'ظ': 'ز', 'ذ': 'ز', 'ث': 'س', 'ص': 'س', 'ط': 'ت', 'ح': 'ه', 'غ': 'ق', 'c': 'k', 'q': 'k', 'v': 'f', 'z': 's', 'y': 'i' };
/** A word as it sounds: alike letters as one, a doubled letter once («مسوول» = «مسول», «bussiness» = «business»). */
export function sound(word: string): string {
  let heard = '';
  for (const letter of word) {
    const as = SOUNDS[letter] ?? letter;
    if (!heard.endsWith(as)) heard += as;
  }
  return heard;
}

/**
 * M365-7: a word written in the OTHER script («بودكاست» for «podcast», «انستقرام» for «instagram», «ماركتنج» for
 * «marketing»): its consonants in one shared alphabet, vowels left out. ج/ق/ك/غ and g/j/k/c/q are one sound here (a
 * Saudi writes «قوقل», an Egyptian «جوجل»). Used only for a word found nowhere, and only on four consonants or more.
 */
const ARABIC_SKELETON: Record<string, string> = {
  'ب': 'b', 'ف': 'f', 'ت': 't', 'ط': 't', 'د': 'd', 'ض': 'd', 'ث': 's', 'س': 's', 'ص': 's', 'ز': 's', 'ذ': 's', 'ظ': 's', 'ش': 'x',
  'ق': 'k', 'ك': 'k', 'ج': 'k', 'غ': 'k', 'ح': 'h', 'خ': 'h', 'ه': 'h', 'ل': 'l', 'م': 'm', 'ن': 'n', 'ر': 'r',
};
const LATIN_SKELETON: Record<string, string> = {
  b: 'b', p: 'b', f: 'f', v: 'f', t: 't', d: 'd', s: 's', z: 's', x: 'x', k: 'k', c: 'k', q: 'k', g: 'k', j: 'k', h: 'h', l: 'l', m: 'm', n: 'n', r: 'r',
};
export function skeleton(word: string): string {
  const latin = /^[a-z]+$/.test(word);
  const spelled = latin
    ? word.replace(/x/g, 'ks').replace(/sh|ch/g, 'x').replace(/th|dh/g, 's').replace(/kh/g, 'h').replace(/gh/g, 'g').replace(/ph/g, 'f').replace(/ck/g, 'k')
    : word.replace(/ه$/, '');
  const table = latin ? LATIN_SKELETON : ARABIC_SKELETON;
  let bones = '';
  for (const letter of spelled) {
    const as = table[letter] ?? '';
    if (as && !bones.endsWith(as)) bones += as;
  }
  return bones;
}
const isLatin = (word: string) => /^[a-z]+$/.test(word);
const isArabic = (word: string) => /^[ؠ-ي]+$/.test(word);

/** The word of the other script the texts hold whose consonants are this word's; `null` = none. */
export function transliterated(word: string, vocabulary: Map<string, number>): string | null {
  const latin = isLatin(word);
  if (!latin && !isArabic(word)) return null;
  // A Latin «word» with no vowel is a key-mash («qwrtsdf»), not a word.
  if (latin && !/[aeiouy]/.test(word)) return null;
  const bones = skeleton(word);
  if (bones.length < 4) return null;
  let best: { word: string; weight: number } | null = null;
  for (const [candidate, weight] of vocabulary) {
    if ((latin ? !isArabic(candidate) : !isLatin(candidate)) || skeleton(candidate) !== bones) continue;
    if (!best || weight > best.weight) best = { word: candidate, weight };
  }
  return best?.word ?? null;
}

/**
 * M365-7: what members type for a thing the texts name otherwise — Gulf words and loanwords (members-type-saudi-
 * dialect). Folded, stemmed spellings on both sides. Tried only for a word found nowhere, and only an alternative the
 * texts really hold is used. Short on purpose: a wrong alias would answer with things nobody asked for.
 */
const ALIASES: Record<string, string[]> = {};
for (const [typed, meant] of [
  ['كوفي كافي كافيه كوفيه كوفيهات كوفيز', 'مقهي مقاهي كافيه قهوه'],
  ['موتر موترات', 'سيارات سياره'],
  ['دكان دكاكين', 'محل محلات متجر'],
  ['جوال جوالات', 'هاتف موبايل جوال'],
  ['ابلكيشن ابليكيشن ابلكيشنات', 'تطبيق تطبيقات'],
  ['اونلاين', 'الكتروني الكترونيه'],
  ['دليفري ديليفري', 'توصيل'],
  ['فلوس بيزات مصاري', 'تمويل'],
  ['دوام شغل', 'وظيفه وظايف توظيف'],
  ['بزنس', 'اعمال تجاره'],
  ['ستارتب ستارتاب', 'ناشيه ناشيات'],
  ['فرنشايز فرانشايز فرانشيز', 'امتياز'],
] as const) {
  const targets = wordsOf(meant);
  for (const word of wordsOf(typed)) ALIASES[word] = targets;
}

/**
 * The word to search instead of one found nowhere: a known Gulf word or loanword's alternative first, then the closest
 * spelling, then the same word in the other script. `null` = nothing (the search then guesses nothing).
 */
export function closest(word: string, vocabulary: Map<string, number>): string | null {
  const meant = (ALIASES[word] ?? []).filter((alternative) => vocabulary.has(alternative)).sort((a, b) => (vocabulary.get(b) ?? 0) - (vocabulary.get(a) ?? 0));
  return meant[0] ?? nearest(word, vocabulary) ?? transliterated(word, vocabulary);
}

/**
 * M365-7: the one order every search of the club follows (the global search here, the Projects Bank tab's box in
 * projectsBank/service.ts), so the two never drift into two engines. `attempt` answers for a list of words, or null
 * when they find nothing. In order: the words as typed; without the words typed around the subject («أبغى», «وش»);
 * then each word found nowhere replaced by `closest` — and only when EVERY such word has one (a search never answers
 * by ignoring what was typed). `corrected` = the words of a repaired answer («هل تقصد»).
 */
export function resolveWords<R>(typed: string[], docs: Indexed[], attempt: (words: string[]) => R | null): { result: R; corrected?: string } | null {
  let result = attempt(typed);
  if (result !== null) return { result };
  const words = telling(typed);
  if (words.length < typed.length) {
    result = attempt(words);
    if (result !== null) return { result };
  }
  const vocabulary = new Map<string, number>();
  for (const doc of docs) {
    for (const word of doc.title) vocabulary.set(word, (vocabulary.get(word) ?? 0) + 3);
    for (const word of doc.rest) vocabulary.set(word, (vocabulary.get(word) ?? 0) + 1);
  }
  const repaired = words.map((word) => (docs.some((doc) => scoreWord(doc, word) > 0) ? word : closest(word, vocabulary)));
  if (repaired.every((word): word is string => word !== null) && repaired.some((word, index) => word !== words[index])) {
    result = attempt(repaired);
    if (result !== null) return { result, corrected: repaired.join(' ') };
  }
  return null;
}
