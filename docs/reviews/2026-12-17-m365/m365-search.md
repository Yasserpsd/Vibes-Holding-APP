# M365 (7) — search that tolerates typos · session `m365-search`

SERVER ONLY. No app file, no package, no native module, no config, no env var, no migration. Nothing committed (rule 2).

## What the owner asked
2026-12-01 («السيرش يكون اقوي… لو كتبت كلمة غلط… يشوف اقرب كلمة»), M317 built the first part (word matching,
ranking, one-slip repair, the advisor's model as last resort). M365 (7) makes the matching itself tolerant. Members
type Saudi first (memory `members-type-saudi-dialect`).

## Search surfaces the app calls (both now share ONE engine, `server/src/search/match.ts`)
1. `GET /api/search` — the global search (`search/service.ts`, M302/M317): projects, events/meetups, services, messages.
2. `GET /api/projects?q=` — the Projects Bank tab's own search box (`projectsBank/service.ts list()`), until now
   plain letters-anywhere with no tolerance at all.
Not searched (unchanged, on purpose): members (directory rules), news (rule 7), videos.

## What was built
**Normalisation** (`normalize()` in match.ts, wraps the shared `fold` — `fold` itself is NOT changed, the directory uses it):
- **Bug fixed:** Arabic-Indic digits ٠–٩ were DELETED by `fold` (they sit inside its mark range U+064B–U+0670), so
  «مركز ١٢» searched only «مركز». Now ٠–٩ and Persian ۰–۹ become 0–9 first.
- a lone hamza dropped («إنشاء» = «انشا»); ؤ/ئ already fold to و/ي (NFKD); Persian/Urdu keyboard letters
  (ک ی ۀ گ پ چ ڤ ژ); Latin accents («café» = «cafe»). Tashkeel, tatweel, أإآ, ة/ه, ى/ي, «ال» + joined prefixes: as before.

**Other forms of a word** (`rootOf()`, one ending dropped: يه ات ين ون ها هم نا ه, and ي/ك only when 4 letters stay;
English plural s): «عيادة» finds «عيادات», «عقارية» finds «عقارات», «مشروعي» finds «مشروع». Ranked BELOW the word
itself: title whole 10 > title beginning 6 > title other form 5 > description whole 4 > other form 3 > beginning 2.

**Repair of a word found nowhere** (`closest()`): in this order —
1. a short curated list of Gulf words / loanwords → what the texts say (كوفي→مقهى, موتر→سيارات, دليفري→توصيل,
   ابلكيشن→تطبيق, جوال, اونلاين, فلوس→تمويل, دوام/شغل→وظيفة, بزنس, ستارتب→ناشئة, فرنشايز→امتياز), used only if the texts hold the alternative;
2. closest spelling by letters (M317: 1 slip for 4–7 letters, 2 for 8+) OR by sound: ض/ظ/ذ/ز, ث/س/ص, ط/ت, ح/ه, ق/غ,
   doubled letters, c/k/q, v/f, z/s, y/i cost nothing. A 3-letter word (never repaired before) is now repaired only by a
   sound-alike letter («ظيف» → «ضيف»), never by a real slip;
3. the other script by consonant skeleton («بودكاست»↔«podcast», «انستقرام»↔«instagram», «ماركتنج»↔«marketing»),
   only with ≥ 4 consonants, and a Latin «word» without a vowel is refused (key-mash).

**One order for both boxes** (`resolveWords()`): as typed → without the filler words (أبغى، وش، ودي…) → repaired, and
only when EVERY missing word has a repair. `SearchService.search` was refactored onto it (same behaviour, all M302/M317
tests pass untouched). The tab box keeps its letters-anywhere answer whenever that finds something (its sort and
filters unchanged); only when it finds NOTHING does it run `resolveWords` over the same filtered rows.

**«Exact first» guarantee:** tolerance is tiered — a repair runs only when the exact tier found nothing, so a typo
match can never outrank or even appear beside an exact one; another form of a word scores below the word itself.

**Rule 4:** the founder's free text is indexed only after `stripContacts` in BOTH boxes (the public mapper already cut
them; this is belt and braces). Tested: a phone, e-mail, its user part, Arabic-digit phone → nothing. No AI call, no
paid service; the M317 advisor fallback is untouched.

**`corrected`** («هل تقصد») — already an optional field of `/api/search`; now also on the `/api/projects` page. The
app ignores both today.

## Before / after (synthetic corpus of the live size — see «not verified»)
| typed | before (HEAD) | after |
|---|---|---|
| عيادة | «بودكاست ريادة الأعمال» (repaired to رياده — wrong) | «منصة حجوزات العيادات», no repair needed |
| مسول | an unrelated project (repaired to نسول) | «مسؤول المبيعات الذكي» |
| أبغى كوفي | nothing | «مقهى القهوة المختصة» (corrected مقهي) |
| ودي اسوي تطبيق ديليفري | nothing | «تطبيق توصيل الطلبات» |
| موتر | nothing | «تأجير السيارات» |
| ابي ابلكيشن توصيل | nothing | «تطبيق توصيل الطلبات» |
| podcast (Arabic-only title) | nothing | «بودكاست ريادة الأعمال» |
| عقارية الرياض | found via repair (corrected عقاري رياض) | found directly (other form), no «corrected» |
| مركز ١٢ | found, but only because ١٢ was wiped from both sides | found on «مركز 12» |
| qwerty / خخخخخ / زمردية | nothing | nothing |
Unchanged and still right: العيادت, مسئول المبيعات, انشاء متجر, markting, Car rentl, الرياظ, وش عندكم مقاهي.
Tab box: «عيادة», «العيادت», «أبغى كوفي» found nothing before (letters anywhere); now they find their projects.

## Speed (measured, 260 projects × 250-word descriptions, 20 000-word vocabulary)
- global search, exact hit: 1–3 ms; typo/alias/transliteration fallback: 6–17 ms (HEAD: 4–8 ms); cold first search with index build: 44 ms.
- tab box: exact 0.7 ms (unchanged path); tolerant fallback 14–20 ms, first one 70 ms (builds the word index once per feed refresh).

## Files touched
- `server/src/search/match.ts` — normalize, rootOf, scoreWord tiers, sound, nearest (sound), skeleton/transliterated, ALIASES, closest, resolveWords.
- `server/src/search/service.ts` — uses `normalize`/`resolveWords`; project index strips contacts.
- `server/src/projectsBank/service.ts` — tab box fallback (`list()`), `wordsOfRow`, contacts stripped in `buildSearchText`.
- `server/src/projectsBank/types.ts` — optional `corrected` on `ProjectsPage` (2 lines).
- `server/src/m365.search.test.ts` — new, 7 tests (normalisation, forms, sound/alias/script, a 21-row typo table
  Arabic/Saudi/English, exact-first, garbage + rule 4, the tab box).
No shared file of the list (app.ts, api.ts, string tables, app.config, tokens) was touched.

## Checks
- `tsc --noEmit`: clean for every file I touched; the only errors are in `src/auth/passkeys.ts` (sibling m365-passkey mid-edit).
- `npm test`: 1165 / 1166 — the one failure is «the catalog is the app's own wording…» (string tables, a sibling's mid-edit).
  All M302 (8), M317 (6), projectsBank tests and the new M365-7 (7) pass. The server has no lint script.

## Owner steps on live systems
None beyond the normal push («ارفع») — server only, no build needed; it works for every app build.

## Proposals awaiting a decision
1. Draw «هل تقصد: …» in the app from `corrected` (both endpoints already send it) — next build if wanted.
2. Grow the Gulf alias list from real searches: log queries that found nothing (counts only, no account) for a month.

## Not verified
- Not run on the LIVE Projects Bank (no live reads in this session); speed and before/after are on a synthetic corpus
  of the live size plus hand-written projects. Worth one read-only try after the push: «عيادة», «أبغى كوفي», «موتر», «podcast».
- The alias list and sound classes are judgement; a wrong alias only acts when the typed word is found nowhere.
