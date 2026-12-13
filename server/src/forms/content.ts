import type { AppLang } from '../lang.js';
import type { KV } from '../store.js';
import { localizeBlock } from '../content/edits.js';
import { FORMS_EN } from '../content/en/forms.js';

/**
 * M16: the registration forms of the websites, native in the app. Each definition is server
 * content (the owner edits every text from «محتوى التطبيق»); the app draws the fields and sends
 * the answers back, the server validates, keeps the submission for the dashboard and mails the
 * management. Field answers are plain strings; an `agree` field arrives as '1' when ticked.
 */
export type FormFieldType = 'text' | 'textarea' | 'select' | 'agree' | 'file';

export type FormFieldDef = {
  key: string;
  label: string;
  type: FormFieldType;
  /** select: the choices. */
  options?: string[];
  placeholder?: string;
  required: boolean;
  /**
   * agree: a page the member can read before ticking.
   * file (M193): the app uploads one attachment (forms/files.ts) and sends its private link as the answer.
   */
  url?: string | null;
  /** Latin input (e-mail, phone, links) is typed left-to-right in both languages. */
  latin?: boolean;
  /** The app fills the field from the signed-in account; the member can still edit it. */
  prefill?: 'firstName' | 'lastName' | 'phone' | 'email';
  /**
   * M360 (owner, 2026-12-13: «يحط link… أو يدوس لا يوجد»): a link field that also takes «لا يوجد» (NONE_ANSWER). The
   * app that knows it draws a «لا يوجد» button under the field; an older app shows a plain field whose placeholder
   * says to write the words. Anything else must look like a link.
   */
  orNone?: boolean;
  /**
   * M360: the field belongs to the form only while another answer says so — `option`: that select holds its choice at
   * this index (the index, because the two languages show different words); `none`: that field was answered «لا يوجد».
   * A field out of the form is neither asked nor kept (forms/service.ts), whatever an older app sent for it.
   */
  showIf?: { key: string; option?: number; none?: boolean };
  /**
   * M360: asked for whenever it is shown. `required` stays false on such a field, so an app that does not know
   * `showIf` never blocks on a question that is not the member's; the server is the judge.
   */
  requiredIfShown?: boolean;
};

/** M360: the one stored spelling of «لا يوجد», whatever the member typed or the app's language. */
export const NONE_ANSWER = 'لا يوجد';
const NONE_WORDS = new Set(['لا يوجد', 'لايوجد', 'لا', 'ليس لدي', 'ليس لدينا', 'none', 'no', 'n/a', 'na', 'nil', 'not available', '-']);

/** M360: the member answered «لا يوجد» — the button's own value, or the words typed in either language. */
export function isNoneAnswer(value: string): boolean {
  return NONE_WORDS.has(
    value
      .trim()
      .replace(/^[«"'“]+|[»"'”.،,!]+$/gu, '')
      .trim()
      .toLowerCase(),
  );
}

export type FormDef = {
  key: string;
  title: string;
  intro: string;
  /** Who may submit: the web form is public; a workshop seat needs the account; M73 «شخصية ومسيرة» needs an ACTIVE membership. */
  access: 'everyone' | 'signedIn' | 'member';
  /** One submission per account (409 after the first); public forms stay repeatable. */
  once: boolean;
  open: boolean;
  closedText: string;
  submitLabel: string;
  successText: string;
  /**
   * Owner (2026-10-25): shown to a NON-MEMBER as a popup right after a successful submission —
   * «لن يُنشر مشروعك… إلا بالاشتراك» with the subscribe button. Empty/absent = no popup.
   */
  memberNudge?: string;
  /**
   * M170 (owner, 2026-10-31): shown to a signed-in NON-MEMBER above the form, before he fills it —
   * the page stays open to everyone, the project waits for the membership. Empty/absent = nothing.
   */
  nonMemberNotice?: string;
  /**
   * M354 (owner, 2026-12-12: «نتعامل فقط مع المشاريع داخل المملكة… حاجة واضحة جدا»): shown to EVERYONE above the form,
   * before the first field. Empty/absent = nothing.
   */
  scopeNotice?: string;
  /**
   * M354 («لو رقمه من خارج السعودية تطلع له النوت دي… وهو بيكتب بياناته»): shown under the phone field while the number
   * typed there is not a Saudi one — the same rule again, where he fills his data. Empty/absent = nothing.
   */
  abroadNotice?: string;
  /**
   * M358 (owner, 2026-12-12: «نضيف دول في آخر حاجة خالص، لازم يكونوا كليكابل… عشان يمشي الطلب»): the heading and the
   * notice of the form's LAST page — how a submitted project is evaluated and where it is shown. The two paths under
   * them are the form's own last fields (`agree`, required: the member taps each before the request goes; the label's
   * first line is the path's title). Empty/absent = nothing.
   */
  pathsTitle?: string;
  pathsNotice?: string;
  /** M291: with `once`, a new request is taken again once the earlier one is closed (done, rejected or cancelled). */
  reopen?: boolean;
  /**
   * M291: a YouTube video id the form's own page plays above its buttons (the founder's page).
   * M348: every form page plays it in the top picture's place, for a visitor as for a member; a service whose button
   * opens the form plays it too (content/services.ts). Empty/absent = the picture. The owner edits it from
   * «القيم والأسعار» (content/values.ts, kind `youtube`).
   */
  video?: string;
  fields: FormFieldDef[];
  order: number;
};

export type FormsContent = { forms: FormDef[]; version: number; updatedAt: string };

export const FORMS_CONTENT_KEY = 'content:forms';

// The شركاء النجاح fields are the web form's own (pvspaces.com/sp/, read 2026-10-04), with the
// M193 (owner, 2026-11-03): the pitch deck is an uploaded attachment again (the link field and the
// yes/no question are gone) — the store binaries carry the document picker since M151. The workshop form keeps only what the web
// flow asks beyond the account itself (the web page registers a hub account; in-app the member is
// already signed in, rule 2).
/** M348: the guide video of شركاء النجاح (youtu.be/4xFJ5ha5ys0) — the seed's value; the owner changes or removes it from the dashboard. */
export const SUCCESS_PARTNERS_VIDEO = '4xFJ5ha5ys0';

/**
 * M354 (owner, 2026-12-12): the programme works with ventures INSIDE Saudi Arabia only — said above the form, and again
 * under the phone field of a number from abroad. Formal Arabic with the Saudi word «جوال».
 */
export const SUCCESS_PARTNERS_SCOPE =
  'نتعامل فقط مع المشاريع داخل المملكة العربية السعودية.\nيمكنك التقديم من أي دولة، بشرط أن يكون مشروعك قائمًا في المملكة أو أن يكون هدفك تأسيسه فيها.\nالمشاريع خارج المملكة لا نتعامل معها.';
export const SUCCESS_PARTNERS_ABROAD =
  'رقم جوالك من خارج المملكة، ونرحّب بطلبك.\nللتذكير: نتعامل فقط مع المشاريع داخل المملكة العربية السعودية، أو التي يعتزم أصحابها تأسيسها فيها.';
/**
 * M354 (owner: «ما بنقبلش اي مشروع غير لما بيكون رافع السجل التجاري… موجودة في السايت وما لقيتهاش في الابليكيشن»): the
 * commercial register as a required attachment, right after the pitch file. Same day: «خليها السجل التجاري أو عقد
 * التأسيس» — the articles of association are taken in its place.
 */
const CR_OR_ARTICLES_LABEL = 'السجل التجاري أو عقد التأسيس: ملف PDF أو صورة';
/** M360 (owner, 2026-12-13: «لازم ناخد منه عقد التأسيس والسجل التجاري», then «ملفين إجباريين»): the register alone — the articles got a field of their own. */
export const CR_FILE_FIELD: FormFieldDef = { key: 'crFile', label: 'السجل التجاري: ملف PDF أو صورة', type: 'file', required: true };
export const ARTICLES_FILE_FIELD: FormFieldDef = { key: 'articlesFile', label: 'عقد التأسيس: ملف PDF أو صورة', type: 'file', required: true };

/**
 * M360 (owner, 2026-12-13, after a call with a programme client: «لازم يحط link الwebsite… لو عنده application لازم يحط
 * link الأندرويد وlink الiOS، أو يختار لا يوجد… ولو عنده application، option إن احنا نعمل له application ده يختفي»):
 * the website is a link or «لا يوجد»; the member says whether the venture has an app; with one, each store is a link
 * or «لا يوجد» and the «build me an app» tick leaves the form; the «build me a website» tick shows only after «لا يوجد».
 */
const LINK_OR_NONE = 'الرابط، أو اكتب «لا يوجد»';
export const WEBSITE_FIELD: FormFieldDef = { key: 'website', label: 'الموقع الإلكتروني لشركتك أو مشروعك', type: 'text', required: true, latin: true, orNone: true, placeholder: LINK_OR_NONE };
/** `hasApp` choices: index 0 = the venture has an app, index 1 = it has none (the two `showIf` rules below read them). */
const HAS_APP = 0;
const NO_APP = 1;
export const APP_FIELDS: FormFieldDef[] = [
  { key: 'hasApp', label: 'هل لمشروعك تطبيق؟', type: 'select', required: true, options: ['نعم', 'لا'] },
  { key: 'androidLink', label: 'رابط تطبيقك على Google Play', type: 'text', required: false, latin: true, orNone: true, placeholder: LINK_OR_NONE, showIf: { key: 'hasApp', option: HAS_APP }, requiredIfShown: true },
  { key: 'iosLink', label: 'رابط تطبيقك على App Store', type: 'text', required: false, latin: true, orNone: true, placeholder: LINK_OR_NONE, showIf: { key: 'hasApp', option: HAS_APP }, requiredIfShown: true },
];
const WANT_WEBSITE_IF: NonNullable<FormFieldDef['showIf']> = { key: 'website', none: true };
const WANT_APP_IF: NonNullable<FormFieldDef['showIf']> = { key: 'hasApp', option: NO_APP };

/**
 * M358 (owner, 2026-12-12): how a submitted project is evaluated and shown — the owner's own wording, the last thing
 * the form says. Two required `agree` fields, so every installed app shows them (as tick boxes) the day the server
 * has them; the app that knows them draws each as a card on a page of its own. First line of a label = the path's title.
 */
export const SUCCESS_PARTNERS_PATHS_TITLE = 'آلية تقييم وعرض مشاريع رواد الأعمال';
export const SUCCESS_PARTNERS_PATHS_NOTICE =
  'تنويه: تخضع المشاريع المقدّمة عبر تطبيق نادي المستثمرين® للدراسة والتقييم وفق المعايير المعتمدة، ويُحدَّد مسار عرض كل مشروع بناءً على نتيجة تقييمه ومدى استيفائه لهذه المعايير، وذلك على النحو التالي:';
export const PATH_FIELDS: FormFieldDef[] = [
  {
    key: 'pathEvents',
    label:
      'المسار الأول: التقييم والعرض ضمن فعاليات النادي\nتتولى شركة PV، من خلال لجنة تقييم مستقلة، دراسة المشروع وتقييمه. وفي حال حصول المشروع على تقييم يتراوح بين 8 و10 من أصل 10، يتبنّى نادي المستثمرين® المشروع ويعرضه ضمن ملتقياته وأمسياته الخاصة الدورية.',
    type: 'agree',
    required: true,
    url: null,
  },
  {
    key: 'pathBank',
    label:
      'المسار الثاني: الإدراج في بنك المشاريع\nفي حال عدم حصول المشروع على القبول أو عدم استيفائه المعايير المعتمدة، يُدرج المشروع في بنك المشاريع، ليكون متاحًا للاطلاع عليه أمام جميع المهتمين من فئتي المحايدين والمستثمرين لمدة عام كامل.',
    type: 'agree',
    required: true,
    url: null,
  },
];

export const FORMS_SEED: FormsContent = {
  forms: [
    {
      key: 'success-partners',
      title: 'التسجيل في شركاء النجاح',
      intro:
        'سجّل مشروعك في برنامج شركاء النجاح بدون رسوم: تراجع لجنة متخصصة تسجيلك، ولا يُنشر المشروع في بنك المشاريع ولا يُعرض على الشركاء المحتملين إلا بعضوية سنوية مفعّلة.',
      // M324: the pitch file is required and an attachment needs an account, so the form does too (it was open to guests).
      access: 'signedIn',
      // M338: one request at a time — the next one is taken once the management closed this one.
      once: true,
      reopen: true,
      open: true,
      closedText: 'التسجيل في البرنامج متوقف حاليًا. تابع إعلانات النادي أو راسل الإدارة.',
      submitLabel: 'إرسال الطلب',
      successText:
        'استلمنا تسجيل مشروعك في شركاء النجاح، وستراجعه لجنة البرنامج وتتواصل معك الإدارة.',
      memberNudge:
        'انتبه: لن يُنشر مشروعك في بنك المشاريع ولن يُعرض على أي من الشركاء المحتملين إلا بعد اشتراكك في العضوية السنوية. فعّل عضويتك الآن ليدخل مشروعك دائرة العرض على مستثمري النادي.',
      nonMemberNotice:
        'يبدو أنك غير عضو مفعّل بعضوية سنوية: سيُراجَع تسجيلك بدون رسوم، لكن لن يُنشر مشروعك ولن يُعرض في بنك المشاريع على الشركاء المحتملين إلا بعد تفعيل العضوية السنوية.',
      scopeNotice: SUCCESS_PARTNERS_SCOPE,
      abroadNotice: SUCCESS_PARTNERS_ABROAD,
      pathsTitle: SUCCESS_PARTNERS_PATHS_TITLE,
      pathsNotice: SUCCESS_PARTNERS_PATHS_NOTICE,
      // M348 (owner, 2026-12-10: «الي يدخل علي شركاء النجاح خليه يشوف الفيديو ده… بدل الصورة… للكل سواء عضو او غير عضو»).
      video: SUCCESS_PARTNERS_VIDEO,
      fields: [
        { key: 'firstName', label: 'الاسم الأول', type: 'text', required: true, prefill: 'firstName' },
        { key: 'lastName', label: 'الاسم الأخير', type: 'text', required: true, prefill: 'lastName' },
        { key: 'country', label: 'الدولة', type: 'text', required: true, placeholder: 'مثال: السعودية' },
        { key: 'city', label: 'المدينة', type: 'text', required: true },
        { key: 'whatsapp', label: 'رقم واتساب', type: 'text', required: true, latin: true, prefill: 'phone' },
        { key: 'email', label: 'البريد الإلكتروني', type: 'text', required: true, latin: true, prefill: 'email' },
        { key: 'company', label: 'اسم الشركة', type: 'text', required: true },
        {
          key: 'stage',
          label: 'ما المرحلة التي تصف مشروعك؟',
          type: 'select',
          required: true,
          options: ['لدي منتج أولي', 'بدأت بتحقيق دخل', 'في مرحلة التوسع', 'أخرى'],
        },
        {
          key: 'sector',
          label: 'القطاع',
          type: 'select',
          required: true,
          options: [
            'التكنولوجيا والبرمجيات',
            'الصحة والتكنولوجيا الحيوية',
            'التعليم والتدريب',
            'الطاقة والاستدامة',
            'الخدمات المالية والتكنولوجيا المالية',
            'التجارة والتجزئة',
            'الاستشارات والتطوير الإداري',
            'السياحة والضيافة',
            'الخدمات اللوجستية والنقل',
            'الترفيه والإعلام',
            'الصناعة والتصنيع المتقدم',
            'العقار والتطوير العمراني',
            'الأمن السيبراني وحلول البيانات',
            'الغذاء والمشروبات',
            'أخرى',
          ],
        },
        { key: 'summary', label: 'وصف موجز للشركة أو الفكرة أو الشراكة المقترحة', type: 'textarea', required: true },
        {
          key: 'deckFile',
          // M324 (owner, 2026-12-02: «خلّي رفع ملف العرض إجباري»): both registrations so far came without a file.
          label: 'ملف Pitch Deck أو ملخص الجدوى: PDF أو PowerPoint أو Word أو صورة',
          type: 'file',
          required: true,
        },
        CR_FILE_FIELD,
        ARTICLES_FILE_FIELD,
        // M360: the website is a link or «لا يوجد» (it was optional).
        WEBSITE_FIELD,
        // M268 (owner, 2026-11-22): the two things the programme can build for the venture. Optional tick boxes; each
        // says plainly that choosing it opens a negotiation on the percentage, above the 10% of the line below.
        // M360: each shows only to the venture that has none — no website («لا يوجد»), no app («لا»).
        {
          key: 'wantWebsite',
          label: 'أرغب في إنشاء موقع إلكتروني تعريفي لمشروعي ضمن البرنامج، وأعلم أن النسبة المطروحة ستكون محل تفاوض وستزيد عن 10% (اختياري).',
          type: 'agree',
          required: false,
          url: null,
          showIf: WANT_WEBSITE_IF,
        },
        ...APP_FIELDS,
        {
          key: 'wantApp',
          label:
            'أرغب في تصميم تطبيق لمشروعي ونشره بالكامل على Google Play و App Store بدون أي رسوم ضمن البرنامج، وأعلم أن النسبة المطروحة ستكون محل تفاوض وستزيد عن 10% (اختياري).',
          type: 'agree',
          required: false,
          url: null,
          showIf: WANT_APP_IF,
        },
        {
          key: 'ownership',
          label:
            'قبلت أن تحصل Vibes Ventures على نسبة 10% كملكية رسمية في نشاطك في حال إتمام أي شراكة مع أعضاء النادي، وفق بنود وضوابط اتفاقية برنامج شركاء النجاح.',
          type: 'agree',
          required: true,
          url: 'https://vibesholding.com/sp/',
        },
        {
          key: 'nda',
          label: 'اطلعت على اتفاقية عدم الإفصاح (NDA) وقرأت جميع بنودها، وأوافق عليها وألتزم بكافة الشروط والأحكام الواردة فيها.',
          type: 'agree',
          required: true,
          url: null,
        },
        // M358: the two paths close the form.
        ...PATH_FIELDS,
      ],
      order: 1,
    },
    {
      key: 'workshop',
      title: 'التسجيل في ورشة العمل',
      intro:
        'ورشة «مشروعك من الفكرة إلى التنفيذ»: ثلاثة أيام عملية من 17 إلى 19 أكتوبر 2026 في مقر النادي بالرياض وعبر الإنترنت. بعد التسجيل تتواصل معك الإدارة لإتمام الرسوم وتأكيد مقعدك.',
      access: 'signedIn',
      once: true,
      open: true,
      closedText: 'التسجيل في الورشة الحالية مغلق. تابع إعلانات النادي للورشة القادمة.',
      submitLabel: 'تسجيل',
      successText: 'استلمنا تسجيلك في الورشة، وستتواصل معك الإدارة لتأكيد مقعدك وإتمام الرسوم.',
      fields: [
        { key: 'city', label: 'المدينة', type: 'text', required: true },
        { key: 'mode', label: 'طريقة الحضور', type: 'select', required: true, options: ['حضوريًا في مقر النادي بالرياض', 'عبر الإنترنت'] },
        { key: 'bio', label: 'نبذة مختصرة عنك وعن نشاطك', type: 'textarea', required: true },
        { key: 'terms', label: 'أوافق على الشروط والأحكام الخاصة بالورشة.', type: 'agree', required: true, url: 'https://vcmem.com/workshop/' },
      ],
      order: 2,
    },
    // M73 note: the «شخصية ومسيرة» application lives in the M11 profiles pipeline (/people/apply:
    // apply → committee review → published as it is), NOT here — a forms inbox would have made the
    // admin retype every approved profile. The 'member' access level stays available for later forms.
    // M83 (owner, 2026-10-17): the club publishes the entrepreneur's app on both stores — the one
    // condition is an active annual membership, so this is the first 'member' form.
    {
      key: 'app-publish',
      title: 'نشر تطبيقك على Android و iOS',
      intro:
        'بعضويتك السنوية ينشر النادي تطبيقك على Google Play وApp Store بدون رسوم. املأ بيانات تطبيقك وستتواصل معك الإدارة لاستلام الملفات وإتمام النشر.',
      access: 'member',
      once: false,
      open: true,
      closedText: 'استقبال طلبات النشر متوقف حاليًا. تابع إعلانات النادي أو راسل الإدارة.',
      submitLabel: 'أرسل طلب النشر',
      successText: 'استلمنا طلب نشر تطبيقك، وستتواصل معك الإدارة لاستلام الملفات وحسابات المتاجر وإتمام النشر.',
      fields: [
        { key: 'appName', label: 'اسم التطبيق', type: 'text', required: true },
        { key: 'summary', label: 'وصف مختصر للتطبيق وما يقدمه', type: 'textarea', required: true },
        { key: 'platforms', label: 'المنصات المطلوبة', type: 'select', required: true, options: ['Android وiOS معًا', 'Android فقط', 'iOS فقط'] },
        { key: 'status', label: 'حالة التطبيق', type: 'select', required: true, options: ['جاهز للنشر', 'قيد التطوير', 'فكرة أحتاج تطويرها أولًا'] },
        { key: 'link', label: 'رابط تجريبي أو موقع التطبيق (اختياري)', type: 'text', required: false, latin: true },
        { key: 'whatsapp', label: 'رقم واتساب للتواصل', type: 'text', required: true, latin: true, prefill: 'phone' },
        { key: 'ownership', label: 'أقرّ بأنني مالك التطبيق أو مفوَّض رسميًا بنشره.', type: 'agree', required: true },
      ],
      order: 3,
    },
    // M119 (owner, 2026-10-21): one registration form per club meetup (vibesholding.com/mup).
    // The app renders each under its meetup page (content/meetups.ts); repeat registrations stay
    // open because every meetup recurs.
    {
      key: 'meetup-five-minutes',
      title: 'التسجيل في ملتقى «5 دقائق»',
      intro: 'سجّل حضورك أو قدّم مشروعك في ملتقى «5 دقائق»، وستتواصل معك الإدارة لتأكيد التفاصيل وموعد الملتقى القادم.',
      access: 'signedIn',
      once: false,
      open: true,
      closedText: 'التسجيل في الملتقى مغلق حاليًا. تابع إعلانات النادي للملتقى القادم.',
      submitLabel: 'سجّل الآن',
      successText: 'استلمنا تسجيلك في ملتقى «5 دقائق»، وستتواصل معك الإدارة لتأكيد التفاصيل والموعد.',
      fields: [
        {
          key: 'role',
          label: 'صفة مشاركتك',
          type: 'select',
          required: true,
          options: ['أعرض مشروعي كرائد أعمال', 'أحضر كمستثمر', 'أحضر للتعرّف على التجربة'],
        },
        { key: 'project', label: 'اسم مشروعك في بنك المشاريع (لمن يعرض مشروعه)', type: 'text', required: false },
        { key: 'mode', label: 'طريقة الحضور', type: 'select', required: true, options: ['حضوريًا في مقر النادي بالرياض', 'عبر الإنترنت'] },
        { key: 'whatsapp', label: 'رقم واتساب للتواصل', type: 'text', required: true, latin: true, prefill: 'phone' },
        { key: 'notes', label: 'ملاحظات إضافية (اختياري)', type: 'textarea', required: false },
      ],
      order: 4,
    },
    {
      key: 'meetup-private-pitch',
      title: 'التسجيل في ملتقى «الطرح الخاص»',
      intro: 'سجّل حضورك في ملتقى «الطرح الخاص» (S-Event)، وستتواصل معك الإدارة بتفاصيل الطرح القادم وموعده.',
      access: 'signedIn',
      once: false,
      open: true,
      closedText: 'التسجيل في الملتقى مغلق حاليًا. تابع إعلانات النادي للطرح القادم.',
      submitLabel: 'سجّل حضورك',
      successText: 'استلمنا تسجيلك في ملتقى «الطرح الخاص»، وستتواصل معك الإدارة بتفاصيل الطرح القادم.',
      fields: [
        { key: 'mode', label: 'طريقة الحضور', type: 'select', required: true, options: ['حضوريًا في مقر النادي بالرياض', 'عبر الإنترنت'] },
        { key: 'whatsapp', label: 'رقم واتساب للتواصل', type: 'text', required: true, latin: true, prefill: 'phone' },
        { key: 'bio', label: 'نبذة مختصرة عنك وعن اهتمامك', type: 'textarea', required: true },
      ],
      order: 5,
    },
    {
      key: 'meetup-elite-challenge',
      title: 'التسجيل في ملتقى «تحدي النخبة»',
      intro: 'انضم إلى ملتقى «تحدي النخبة»: مستثمرون يتنافسون على شراكات نوعية مع مشاريع معتمدة من بنك المشاريع.',
      access: 'signedIn',
      once: false,
      open: true,
      closedText: 'التسجيل في الملتقى مغلق حاليًا. تابع إعلانات النادي للملتقى القادم.',
      submitLabel: 'انضم الآن',
      successText: 'استلمنا تسجيلك في ملتقى «تحدي النخبة»، وستتواصل معك الإدارة لتأكيد التفاصيل والموعد.',
      fields: [
        {
          key: 'side',
          label: 'صفة مشاركتك',
          type: 'select',
          required: true,
          options: ['أنضم كمستثمر', 'أرشّح مشروعي للعرض'],
        },
        { key: 'project', label: 'اسم مشروعك في بنك المشاريع (لمن يرشّح مشروعه)', type: 'text', required: false },
        { key: 'mode', label: 'طريقة الحضور', type: 'select', required: true, options: ['حضوريًا في مقر النادي بالرياض', 'عبر الإنترنت'] },
        { key: 'whatsapp', label: 'رقم واتساب للتواصل', type: 'text', required: true, latin: true, prefill: 'phone' },
        { key: 'bio', label: 'نبذة مختصرة عنك', type: 'textarea', required: true },
      ],
      order: 6,
    },
    {
      key: 'meetup-open-day',
      title: 'التسجيل في ملتقى «اليوم المفتوح»',
      intro: 'انضم إلى «اليوم المفتوح»: مساحة حرة للتعارف وتبادل التجارب بين أعضاء النادي بلا أجندة مسبقة.',
      access: 'signedIn',
      once: false,
      open: true,
      closedText: 'التسجيل في الملتقى مغلق حاليًا. تابع إعلانات النادي لليوم المفتوح القادم.',
      submitLabel: 'انضم الآن',
      successText: 'استلمنا تسجيلك في «اليوم المفتوح»، وستتواصل معك الإدارة بالموعد والتفاصيل.',
      fields: [
        { key: 'mode', label: 'طريقة الحضور', type: 'select', required: true, options: ['حضوريًا في مقر النادي بالرياض', 'عبر الإنترنت'] },
        { key: 'whatsapp', label: 'رقم واتساب للتواصل', type: 'text', required: true, latin: true, prefill: 'phone' },
        { key: 'topic', label: 'موضوع أو تجربة تودّ الحديث عنها (اختياري)', type: 'textarea', required: false },
      ],
      order: 7,
    },
    {
      key: 'meetup-your-own',
      title: 'اصنع ملتقاك الخاص',
      intro: 'احكِ لنا عن ملتقاك: نتولى دعوة المهتمين وإدارة الملتقى باحترافية في مقر النادي وعبر الإنترنت، وستتواصل معك الإدارة بالتفاصيل والترتيبات.',
      access: 'signedIn',
      once: false,
      open: true,
      closedText: 'استقبال طلبات الملتقيات الخاصة متوقف حاليًا. راسل الإدارة أو تابع إعلانات النادي.',
      submitLabel: 'اصنع ملتقاك الآن',
      successText: 'استلمنا طلب ملتقاك الخاص، وستتواصل معك الإدارة لتفاصيل الترتيبات والموعد.',
      fields: [
        {
          key: 'goal',
          label: 'هدف ملتقاك',
          type: 'select',
          required: true,
          options: ['طرح مشروعي الخاص', 'إقامة ورشة عمل', 'تدشين منتج جديد', 'جذب مهتمين بفكرتي', 'البحث عن شركاء', 'أخرى'],
        },
        { key: 'idea', label: 'احكِ لنا عن فكرة ملتقاك', type: 'textarea', required: true },
        { key: 'audience', label: 'الجمهور الذي تريد الوصول إليه', type: 'text', required: true },
        { key: 'whatsapp', label: 'رقم واتساب للتواصل', type: 'text', required: true, latin: true, prefill: 'phone' },
      ],
      order: 8,
    },
    // M291 (owner, 2026-11-29: «طلب التواصل مع المؤسس نفس فكرة الصفحة دي بالظبط… ويبقي فقط يدوس علي بوتون لان
    // بالفعل عندي كل بياناته»; «لكل الناس اي حد عنده حساب في التطبيق»): the site's «لقاء مع المؤسس» form
    // (vibesholding.com, read the same day) without its fields — the account already holds the name, the number
    // and the address, so the one answer left is how to meet, and each choice is a button of the page (/founder).
    {
      key: 'founder-meeting',
      title: 'لقاء مع المؤسس',
      intro:
        'العلاقات تبدأ بلقاء.\nلقاء ودّي مباشر مع المهندس سالم المسرحي، مؤسس Vibes Ventures، حضوريًّا في مقر Investors Club بالرياض أو عبر الإنترنت؛ نتعرّف فيه على طموحك ونبحث كيف نبني القيمة معًا.',
      access: 'signedIn',
      once: true,
      reopen: true,
      open: true,
      closedText: 'استقبال طلبات لقاء المؤسس متوقف حاليًا. تابع إعلانات النادي أو راسل الإدارة.',
      submitLabel: 'اطلب اللقاء',
      successText: 'استلمنا طلبك. سيتواصل معك فريق النادي على واتساب لتحديد موعد اللقاء.',
      video: 'Cgyc2hzwqok',
      fields: [{ key: 'method', label: 'طريقة اللقاء', type: 'select', required: true, options: ['حضوريًّا في مقر النادي بالرياض', 'عن بُعد عبر الإنترنت'] }],
      order: 9,
    },
  ],
  // v7 (owner, 2026-10-26): «نشر تطبيقك على Android و iOS» replaces «على المتجرين».
  // v8 (M170, 2026-10-31): the non-member notice above the شركاء النجاح form.
  // v9 (M193, 2026-11-03): the pitch deck is an uploaded file (no link field, no yes/no question).
  // v11 (M291, 2026-11-29): «لقاء مع المؤسس» — ADDED to a stored v10 block, never written over it (see ensureFormsSeed).
  // v12 (M324, 2026-12-02): the شركاء النجاح pitch file is required — PATCHED into a stored block (see ensureFormsSeed).
  // v13 (M338, 2026-12-08): شركاء النجاح takes one request at a time (once + reopen) — PATCHED into a stored block.
  // v14 (M348, 2026-12-10): شركاء النجاح opens on its guide video — PATCHED into a stored block that has none.
  // v15 (M354, 2026-12-12): شركاء النجاح says «inside Saudi Arabia only» (two notices) and asks for the commercial
  // register — PATCHED into a stored block that has none of them.
  // v16 (M358, 2026-12-12): شركاء النجاح ends with how a project is evaluated and shown (a heading, a notice and two
  // required paths) — PATCHED into a stored block that has none of them.
  // v17 (M360, 2026-12-13): شركاء النجاح asks for the register AND the articles (two attachments), the website as a link
  // or «لا يوجد», and whether the venture has an app (with its two store links) — PATCHED into a stored block.
  version: 17,
  updatedAt: '2026-12-13T00:00:00.000Z',
};

/** The seed versions whose stored block only lacks the forms added since: those are appended, the rest is kept. */
const ADDITIVE_FROM = 10;

/** M324: the stored شركاء النجاح form with its pitch file required (every other form and field is returned as it is). */
function requireDeckFile(form: FormDef): FormDef {
  if (form.key !== 'success-partners') return form;
  return {
    ...form,
    access: form.access === 'everyone' ? 'signedIn' : form.access,
    fields: form.fields.map((field) => (field.key === 'deckFile' && field.type === 'file' ? { ...field, required: true, label: field.label.replace(/\s*\(اختياري\)/u, '') } : field)),
  };
}

/**
 * M338 (owner, 2026-12-08: «ميقدرش يقدم تاني غير لما يوصل رد من الإدارة»): the stored شركاء النجاح form takes one
 * request at a time — a request still waiting holds the next one back, a closed one opens the form again.
 */
function holdUntilReply(form: FormDef): FormDef {
  return form.key === 'success-partners' ? { ...form, once: true, reopen: true } : form;
}

/**
 * M348: the stored شركاء النجاح form gains its guide video — only while it carries no `video` field at all, so a video
 * the owner already chose (or removed: an empty string) is never written over.
 */
function guideVideo(form: FormDef): FormDef {
  return form.key === 'success-partners' && typeof form.video !== 'string' ? { ...form, video: SUCCESS_PARTNERS_VIDEO } : form;
}

/**
 * M354: the stored شركاء النجاح form gains the two «inside Saudi Arabia only» notices and the commercial-register
 * attachment (after the pitch file) — each only while the block does not carry it, so the owner's own wording, an
 * emptied notice or an edited field is never written over.
 */
function saudiOnly(form: FormDef): FormDef {
  if (form.key !== 'success-partners') return form;
  const fields = form.fields.some((field) => field.key === CR_FILE_FIELD.key)
    ? form.fields
    : form.fields.flatMap((field) => (field.key === 'deckFile' ? [field, CR_FILE_FIELD] : [field]));
  return {
    ...form,
    scopeNotice: typeof form.scopeNotice === 'string' ? form.scopeNotice : SUCCESS_PARTNERS_SCOPE,
    abroadNotice: typeof form.abroadNotice === 'string' ? form.abroadNotice : SUCCESS_PARTNERS_ABROAD,
    // A block whose pitch-file field was removed still gets the register, at the end of the typed fields.
    fields: fields.some((field) => field.key === CR_FILE_FIELD.key) ? fields : [...fields, CR_FILE_FIELD],
  };
}

/**
 * M358: the stored شركاء النجاح form gains the closing heading, its notice and the two paths (at the very end) — each
 * only while the block does not carry it, so the owner's own wording or an emptied text is never written over.
 */
function evaluationPaths(form: FormDef): FormDef {
  if (form.key !== 'success-partners') return form;
  const missing = PATH_FIELDS.filter((path) => !form.fields.some((field) => field.key === path.key));
  return {
    ...form,
    pathsTitle: typeof form.pathsTitle === 'string' ? form.pathsTitle : SUCCESS_PARTNERS_PATHS_TITLE,
    pathsNotice: typeof form.pathsNotice === 'string' ? form.pathsNotice : SUCCESS_PARTNERS_PATHS_NOTICE,
    fields: [...form.fields, ...missing],
  };
}

/** The new fields right before the first of the anchors the form holds; with none of them, at the end. */
function insertBefore(fields: FormFieldDef[], anchors: string[], added: FormFieldDef[]): FormFieldDef[] {
  if (!added.length) return fields;
  const anchor = anchors.find((key) => fields.some((field) => field.key === key));
  if (!anchor) return [...fields, ...added];
  return fields.flatMap((field) => (field.key === anchor ? [...added, field] : [field]));
}

/**
 * M360: the stored شركاء النجاح form gains the company data the owner asked for on 2026-12-13 — the articles as a
 * second attachment (the register's label loses «أو عقد التأسيس» only while it is still M354's own wording), the
 * website as a required link-or-«لا يوجد», the app question with its two store links, and the two «build it for me»
 * ticks shown only to the venture that has none. A field the block already holds keeps the owner's label.
 */
function companyData(form: FormDef): FormDef {
  if (form.key !== 'success-partners') return form;
  const has = (list: FormFieldDef[], key: string): boolean => list.some((field) => field.key === key);
  const patched = form.fields.map((field): FormFieldDef => {
    if (field.key === CR_FILE_FIELD.key && field.label === CR_OR_ARTICLES_LABEL) return { ...field, label: CR_FILE_FIELD.label };
    if (field.key === WEBSITE_FIELD.key && field.type === 'text') {
      return { ...field, required: true, orNone: true, label: field.label.replace(/\s*\(اختياري\)/u, ''), placeholder: field.placeholder || WEBSITE_FIELD.placeholder };
    }
    if (field.key === 'wantWebsite' && !field.showIf) return { ...field, showIf: WANT_WEBSITE_IF };
    if (field.key === 'wantApp' && !field.showIf) return { ...field, showIf: WANT_APP_IF };
    return field;
  });
  // The articles sit right after the register; a block without the register gets them before the website.
  const withArticles = has(patched, ARTICLES_FILE_FIELD.key)
    ? patched
    : has(patched, CR_FILE_FIELD.key)
      ? patched.flatMap((field) => (field.key === CR_FILE_FIELD.key ? [field, ARTICLES_FILE_FIELD] : [field]))
      : insertBefore(patched, [WEBSITE_FIELD.key, 'wantWebsite', 'wantApp', 'ownership', 'nda', ...PATH_FIELDS.map((path) => path.key)], [ARTICLES_FILE_FIELD]);
  const closing = ['ownership', 'nda', ...PATH_FIELDS.map((path) => path.key)];
  const withWebsite = has(withArticles, WEBSITE_FIELD.key) ? withArticles : insertBefore(withArticles, ['wantWebsite', 'hasApp', 'wantApp', ...closing], [WEBSITE_FIELD]);
  const missingApp = APP_FIELDS.filter((field) => !has(withWebsite, field.key));
  return { ...form, fields: insertBefore(withWebsite, ['wantApp', ...closing], missingApp) };
}

/** Writes the seed when no forms content exists yet, or when the stored seed is older than this one. */
export async function ensureFormsSeed(kv: KV, options: { force?: boolean } = {}): Promise<boolean> {
  const existing = options.force ? null : await kv.get<FormsContent>(FORMS_CONTENT_KEY);
  if (existing && (existing.version ?? 0) >= FORMS_SEED.version) return false;
  // M291: a block the owner may have edited from the dashboard (a form closed, a wording changed) keeps every form it
  // has; only the forms it does not know yet are added.
  if (existing && (existing.version ?? 0) >= ADDITIVE_FROM) {
    const added = FORMS_SEED.forms.filter((form) => !existing.forms.some((entry) => entry.key === form.key));
    // M324: the one change v12 makes to a form the block already holds — the pitch file becomes required and its label
    // loses the word «(اختياري)», whatever else the owner wrote there.
    const deckDone = (existing.version ?? 0) >= 12 ? existing.forms : existing.forms.map(requireDeckFile);
    // M338: the one change v13 makes to a stored form.
    const held = (existing.version ?? 0) >= 13 ? deckDone : deckDone.map(holdUntilReply);
    // M348: the one change v14 makes to a stored form.
    const guided = (existing.version ?? 0) >= 14 ? held : held.map(guideVideo);
    // M354: the one change v15 makes to a stored form.
    const scoped = (existing.version ?? 0) >= 15 ? guided : guided.map(saudiOnly);
    // M358: the one change v16 makes to a stored form.
    const pathed = (existing.version ?? 0) >= 16 ? scoped : scoped.map(evaluationPaths);
    // M360: the one change v17 makes to a stored form.
    const kept = (existing.version ?? 0) >= 17 ? pathed : pathed.map(companyData);
    await kv.set(FORMS_CONTENT_KEY, { ...existing, forms: [...kept, ...added], version: FORMS_SEED.version, updatedAt: FORMS_SEED.updatedAt });
    return true;
  }
  await kv.set(FORMS_CONTENT_KEY, FORMS_SEED);
  return true;
}

/** The block as the app of one language reads it (see content/edits.ts). */
export async function getFormsContent(kv: KV, lang: AppLang = 'ar'): Promise<FormsContent> {
  return localizeBlock(kv, 'forms', (await kv.get<FormsContent>(FORMS_CONTENT_KEY)) ?? FORMS_SEED, FORMS_EN, lang);
}
