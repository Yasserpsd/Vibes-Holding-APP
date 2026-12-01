/**
 * M315 (owner, 2026-12-01: «اختار للستات صور ستات»): the hub keeps no gender, so the face an account wears BY DEFAULT
 * is chosen from its first name: a name on this list reads as a woman's and gets a woman's face of her country.
 * It is a guess for the default only — every member changes the picture himself — so the list holds names that are
 * women's names in practice and leaves out the ones both carry (نور، جهاد، إحسان، رضا، وسام، صباح، علاء، سلام).
 * A name that is not here keeps a man's face: most accounts are men's, and a miss is one tap to correct.
 */
const ARABIC = `
فاطمة فاطمه عائشة عايشة مريم مريام نورة نوره سارة ساره سارا هند ريم ريما ريماس منى منال أمل آمال هيفاء لطيفة الجوهرة جواهر
العنود البندري مشاعل موضي حصة شيخة لولوة لولو دانة دانا لمى لينا ليان رهف رغد روان رنا رنيم رزان تهاني أسيل غادة غدير
عبير عهود وفاء وعد ولاء هدى هيا هيلة هاجر هالة هناء هنادي نجلاء نجود نوف نهى ندى نادية نوال نسرين ميساء مها مي ميار ملاك
لجين لانا لمياء ليلى كوثر فرح فجر فدوى فوزية غزل عزة عفاف علياء عبلة ضحى صفاء صفية شهد شذى شروق شيماء شيرين شريفة
سلمى سلوى سمر سميرة سمية سهى سهام سوسن سعاد سحر سناء زينب زهراء زهرة زينة ريهام رشا رقية رحاب رباب رانيا راوية رولا
ديما دينا دعاء دلال خلود خديجة خولة حنان حنين حلا حياة حورية حليمة جميلة جنى جيهان جمانة ثريا تغريد تالا تالين بشرى
بسمة بدور بيان آمنة أمينة أميرة أماني أسماء إيمان إيناس آلاء آية أروى أريج إسراء أحلام أفنان ابتسام انتصار ياسمين يسرى
يارا وجدان وسن مروة مرام منيرة مضاوي لبنى قماشة غالية نجاة نعيمة نبيلة نزهة وردة هبة هديل هيام ميرفت ماجدة مديحة
نهلة نرمين سوزان جوري لارا لين ليال ميرا ميس ريتاج رتاج تولين غلا غيداء شوق أثير بتول سديم ضي طيف عالية عائدة
`;
const LATIN = `
fatima fatimah fatma aisha aysha ayesha maryam mariam mariem sara sarah noura nora norah hind reem rima mona muna manal amal
haifa latifa lama lina layan rahaf raghad rawan rana razan tahani aseel ghada abeer wafa huda haya hajar hala hana najla
nouf nada nadia nawal maha may mai lujain lana layla laila leila farah dana dina dima salma samar samira suha sahar zainab
zeinab zainb rasha rania khulood khadija khadijah hanan haneen jamila yasmin yasmine yasmeen yara marwa eman iman amina
amira asma asmaa esraa israa shahad shatha shaima shaimaa sherine shereen heba hiba zara lara
mary maria marie anna anne emma olivia sophia sofia emily jessica jennifer elizabeth linda susan laura julia natalia elena
priya pooja anjali neha sunita deepa kavita mei yuki sakura siti nurul dewi
`;

/** One spelling for matching: no diacritics, one alef, one ya, ة as ه, lower case. */
const fold = (text: string): string =>
  text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[ً-ٰٟـ]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .trim();

const NAMES = new Set(`${ARABIC} ${LATIN}`.split(/\s+/).filter(Boolean).map(fold));

/** Whether the account's first name reads as a woman's (the default face only; see the note above). */
export function looksFemale(name: string): boolean {
  const first = fold(name).split(/\s+/)[0] ?? '';
  return first.length > 1 && NAMES.has(first);
}
