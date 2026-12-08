/**
 * M339 «دليل التطبيق»: what the app does TODAY, for the features the brain's prompt is older than (the prompt on
 * record is v7 of 2026-11-02; the members directory, the waiting lists, the wallet button and the 360-day Success
 * Partners membership all came later). The matching facts ride with the member's message inside the context, next to
 * the live «نشاط العضو» block, so a new feature reaches the advisor with a server deploy and no edit of the live
 * workflow. Each line below repeats what the app's own screens say (app strings, `directory/service.ts`,
 * `waitlist.ts`): keep them in step with the screens, and never put a price, a phone number or a promise here.
 */
export const KNOWLEDGE_HEADER = '═ دليل التطبيق (حقائق حالية من السيرفر عن مزايا التطبيق؛ اعتمدها كما هي ولا تضف خطوات من عندك) ═';
/** At most this many topics per message: the advisor answers one question, not the whole manual. */
export const KNOWLEDGE_TOPICS_MAX = 2;

export type KnowledgeTopic = { key: string; match: RegExp; text: string };

/** Matching runs on folded text: no diacritics or tatweel, one alef, ة → ه, ى → ي, lower-case Latin. */
export const fold = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[ً-ٰٟـ]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim();

export const KNOWLEDGE: KnowledgeTopic[] = [
  {
    key: 'directory',
    match:
      /دليل الاعضاء|طلب تواصل|(اتواصل|التواصل|تواصل|اتعرف|التعرف|تعرفني|اوصل)\s.{0,25}(مستثمر|اعضاء|عضو |رواد|رجال اعمال)|members? directory|contact request|(connect|network|meet)\s.{0,20}(members?|investors?)/,
    text:
      '«دليل الأعضاء» شاشة في التطبيق يظهر فيها من اختار الظهور من الأعضاء (الاسم والفئة والصورة وعلم الدولة فقط). التواصل يكون بزر «طلب تواصل» في بطاقة العضو، وإرساله لصاحب العضوية السنوية بحد 5 طلبات في اليوم. الطلب تراجعه إدارة النادي أولًا ثم يصل العضو فيقبله أو لا، وعند القبول يصل كل طرف رقم الآخر على واتساب تلقائيًا. الظهور في الدليل اختياري من مفتاح «الظهور في دليل الأعضاء»، ولكل بطاقة رمز QR يُعرض في اللقاءات. لا تذكر رقمًا ولا بيانات اتصال لأي عضو.',
  },
  {
    key: 'success_partners',
    match:
      /شركاء النجاح|success partners?|(انشر|نشر|اسجل|تسجيل|اضيف|اضافه|ادرج|ادراج|اعرض|عرض)\s.{0,12}(مشروعي|شركتي|فكرتي)|(publish|list|register|submit)\s.{0,12}my (project|startup|company)/,
    text:
      '«شركاء النجاح» هو طريق صاحب المشروع لتسجيل مشروعه ونشره في بنك المشاريع وعرضه على الشركاء: نموذج «شركاء النجاح» داخل «خدمات النادي». التسجيل بدون رسوم وتراجعه إدارة النادي، وطلب واحد في كل مرة حتى يصله الرد. النشر في بنك المشاريع والعرض على الشركاء لصاحب عضوية سنوية مفعّلة. عضوية شركاء النجاح تمنحها الإدارة ومدتها 360 يومًا بمزايا العضوية السارية، وعدّادها يظهر في «بطاقة العضوية». وهي غير «شركاؤنا» (خصومات الشركاء) وغير «شخصية ومسيرة» (التعريف الشخصي بالعضو).',
  },
  {
    key: 'waitlist',
    match:
      /قا[ئي]مه الانتظار|(لقاء|ملتقي|ورشه|فعاليه|مقاعد|مقعد|حجز)\s?.{0,25}(مليان|ممتل[ئي]|اكتمل|مكتمل|خلصت|ما في مقاعد|مافي مقاعد)|(مليان|ممتل[ئي]|اكتمل|مكتمل)\s?.{0,25}(لقاء|ملتقي|ورشه|فعاليه|مقاعد)|wait ?list|sold out|fully booked|(event|meetup) is full/,
    text:
      'اللقاء الذي اكتملت مقاعده يعرض في شاشته زر «انضم لقائمة الانتظار» بدل الحجز، ويرى العضو ترتيبه فيها ويستطيع الخروج منها. عند توفر مقعد يصل صاحب الدور الأول إشعار في التطبيق ويُحفظ له المقعد حتى 12 ساعة ليؤكده. وإن كان اللقاء يتيح الحضور أونلاين فالحضور أونلاين متاح له دون انتظار.',
  },
  {
    key: 'hq_room',
    match: /(غرفه|غرفة|قاعه) ?(ال)?اجتماع|(احجز|حجز)\s.{0,20}(مكتب|المقر|قاعه|غرفه)|meeting room|book\s.{0,15}(office|room|hq)/,
    text:
      'حجز غرفة الاجتماعات أو المكتب من شاشة «مقر النادي»: يختار العضو اليوم والوقت وعدد الساعات، ويُخصم الحجز من رصيد ساعاته السنوي الظاهر في الشاشة نفسها. الوقت المحجوز بالكامل يعرض «انضم لقائمة الانتظار». الرصيد يتجدد مع سنة العضوية الجديدة.',
  },
  {
    key: 'wallet_card',
    match:
      /(بطاق|عضوي).{0,30}(محفظ|wallet)|(محفظ|wallet).{0,30}(بطاق|عضوي|جوال|ايفون|اندرويد)|(apple|google) wallet|add to wallet/,
    text:
      'زر «أضف إلى المحفظة» مكانه شاشة «بطاقة العضوية» (Apple Wallet على iPhone و Google Wallet على Android)، ويظهر حين تكون الخدمة مفعّلة. إن لم يجده العضو في تلك الشاشة فالخدمة لم تُفعَّل بعد: قل ذلك بصدق ولا تذكر خطوات أخرى، والبطاقة برقمها متاحة دائمًا في الشاشة نفسها.',
  },
];

const clip = (value: string, max: number): string => (value.length > max ? `${value.slice(0, Math.max(0, max - 1))}…` : value);

/**
 * The facts for what this message asks about, under the heading the brain is told to trust; '' when nothing
 * matches. `room` = how many characters the block may take (the caller keeps the whole context short enough for
 * the fast model); a block that cannot hold the heading and a useful sentence is left out.
 */
export function knowledgeFor(message: string, room = 1200): string {
  const folded = fold(message);
  if (!folded) return '';
  const hits = KNOWLEDGE.filter((topic) => topic.match.test(folded)).slice(0, KNOWLEDGE_TOPICS_MAX);
  if (!hits.length) return '';
  const block = [KNOWLEDGE_HEADER, ...hits.map((topic) => `• ${topic.text}`)].join('\n');
  if (room < KNOWLEDGE_HEADER.length + 120) return '';
  return clip(block, room);
}
