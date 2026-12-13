import { getAboutContent } from '../content/about.js';
import { getGoldenContent } from '../content/golden.js';
import { getHomeContent, type PortalKey } from '../content/home.js';
import { getHqContent } from '../content/hq.js';
import { getMembershipContent } from '../content/membership.js';
import { getServicesContent, pricedOptions, type Service } from '../content/services.js';
import type { AppLang } from '../lang.js';
import { PartnersService } from '../partners/service.js';
import type { NewsService } from '../news/service.js';
import type { PostsService } from '../posts/service.js';
import { storedBrief } from '../projectsBank/brief.js';
import { stripContacts } from '../projectsBank/redact.js';
import type { ProjectsService } from '../projectsBank/service.js';
import type { RatingSummary } from '../ratings/service.js';
import type { MarketsService } from '../markets/service.js';
import type { KV } from '../store.js';
import type { VideosService } from '../videos/service.js';

/**
 * What the member is looking at when he asks «المستشار» (docs/BRIDGE_V2.md 4): the app sends only a type and an id, and
 * the server builds `context{type, id, title, text}` from its own public data. So nothing private can ride along:
 * a project is its public feed fields with contact data stripped (rule 4, no founder contacts, no pitch deck); a news
 * item is the original title, the source's name and the source's own snippet, nothing rewritten (rule 7).
 */
export type AdvisorContext =
  | { type: 'project'; id: number; selection?: string | null }
  | { type: 'news'; id: string; selection?: string | null }
  | { type: 'portal'; id: PortalKey; selection?: string | null }
  | { type: 'service'; id: string; selection?: string | null }
  | { type: 'post'; id: string; selection?: string | null }
  | { type: 'video'; id: string; selection?: string | null }
  | { type: 'screen'; id: string; selection?: string | null };

/** `context` of the hub's `message` op: what reaches the workflow as `focus`. */
export type HubFocus = { type: string; id: string; title: string; text: string; selection?: string };
export type ResolvedContext = { url: string; title: string; focus: HubFocus | null };

export const CONTEXT_TEXT_MAX = 6000;
const SELECTION_MAX = 1000;
/** M201: the brief's share of a project context, so the founder's description keeps the rest. */
const BRIEF_TEXT_MAX = 2500;
const APP = 'تطبيق نادي المستثمرين';
const NONE: ResolvedContext = { url: '', title: '', focus: null };

/** What suits whoever stands at a portal (the owner's direction, 2026-09-21): a fact the adviser builds on. */
const PORTAL_NOTES: Partial<Record<PortalKey, string>> = {
  neutral:
    'يناسب المحايد الذي لم يحدّد وجهته بعد: حضور ملتقيات النادي وندواته وورش عمله الدورية في مقر النادي بالرياض، والحضور متاح عبر الإنترنت أينما كان. المحايد العضو يستفيد من كل خدمات النادي ويحضر كل الورش والملتقيات، وإن فاته الحضور يشاهد تسجيلات المحاضرات كاملة بدون شروط طوال مدة عضويته.',
};
const PORTAL_TITLES: Record<PortalKey, string> = {
  investor: 'بوابة المستثمر',
  entrepreneur: 'بوابة رواد الأعمال',
  neutral: 'بوابة المحايدين',
};

/** App screens the advisor can be opened from. The text says what the screen offers, from the server's own content. */
const SCREENS: Record<string, { title: string; text: string }> = {
  home: { title: 'الشاشة الرئيسية', text: 'الرئيسية: رسائل الإدارة، بوابات المستثمر ورواد الأعمال والمحايدين، المشاريع الذهبية، العضوية، الخدمات والفيديو.' },
  projects: { title: 'بنك المشاريع', text: 'بنك المشاريع: مشاريع حقيقية تبحث عن شراكات، تُصفّى بالقطاع والمرحلة. زر «فتح البيانات» في شاشة المشروع يخصم من رصيد العضو فور الضغط، وبعده مباشرة تظهر بيانات التواصل مع المؤسس وملف العرض التقديمي ويتواصل معه مباشرة. المشاريع الذهبية لا تستهلك رصيدًا.' },
  news: { title: 'أخبار الأعمال', text: 'الأخبار: عناوين ومقتطفات من مصادرها الأصلية كما هي، مع زر «اقرأ من المصدر». قرارات وأنظمة المملكة في قسم مستقل.' },
  videos: { title: 'مكتبة الفيديو', text: 'مكتبة الفيديو: حلقات ولقاءات قناة نادي المستثمرين.' },
  posts: { title: 'رسائل الإدارة', text: 'رسائل الإدارة: ما تنشره إدارة النادي للأعضاء من إعلانات وفعاليات.' },
  advisor: { title: 'المستشار', text: 'محادثة المستشار: المحادثة نفسها التي يراها العضو في مواقع المنظومة.' },
  account: { title: 'حسابي', text: 'حساب العضو: بياناته وحالة عضويته وعملياته داخل التطبيق.' },
};

/**
 * The English app (M27): the brain's prompt shows the page title (its first 90 characters) and the focus text first,
 * so both carry the request to answer in English. No fabricated focus: one would send every message to the deep model.
 */
const ENGLISH_TITLE = `${APP} (English: reply in English)`;
const ENGLISH_NOTE = 'العضو يستخدم النسخة الإنجليزية من التطبيق: أجب بالإنجليزية. (The member uses the English version of the app: reply in English.)';

function inEnglish(found: ResolvedContext): ResolvedContext {
  const title = found.title ? `${ENGLISH_TITLE} — ${found.title}` : ENGLISH_TITLE;
  const focus = found.focus ? { ...found.focus, text: `${ENGLISH_NOTE}\n${found.focus.text}` } : null;
  return { ...found, title, focus };
}

const clip = (value: string, max: number): string => value.replace(/[ \t]+/g, ' ').trim().slice(0, max);
const sar = (amount: number): string => `${new Intl.NumberFormat('en-US').format(amount)} ريال`;
/** M359: the priced choices of a service (Pitch Deck: one language, or Arabic + English), so the adviser quotes each one right. */
const optionLines = (service: Service): string[] =>
  pricedOptions(service).map((option) => `خيار «${option.label}»: ${sar(option.amount)}${option.memberAmount !== null ? `، ولأعضاء العضوية السنوية ${sar(option.memberAmount)}` : ''}. ${option.note}`);
const lines = (rows: (string | null | undefined | false)[]): string => rows.filter((row): row is string => Boolean(row)).join('\n');

type Deps = { projects: ProjectsService; news: NewsService; kv: KV; posts?: PostsService; videos?: VideosService; markets?: MarketsService; ratingOf?: (projectId: number) => RatingSummary };

export class ContextResolver {
  constructor(private readonly deps: Deps) {}

  async resolve(context: AdvisorContext | null, lang: AppLang = 'ar'): Promise<ResolvedContext> {
    const found = await this.resolved(context);
    return lang === 'en' ? inEnglish(found) : found;
  }

  private async resolved(context: AdvisorContext | null): Promise<ResolvedContext> {
    if (!context) return NONE;
    const found = await this.find(context);
    if (!found.focus) return found;
    const selection = clip(stripContacts(context.selection ?? ''), SELECTION_MAX);
    return { ...found, title: found.title.slice(0, 200), focus: { ...found.focus, title: found.focus.title.slice(0, 200), text: found.focus.text.slice(0, CONTEXT_TEXT_MAX), ...(selection ? { selection } : {}) } };
  }

  private async find(context: AdvisorContext): Promise<ResolvedContext> {
    const focus = (title: string, text: string): HubFocus => ({ type: context.type, id: String(context.id), title, text });
    switch (context.type) {
      case 'project': {
        const project = this.deps.projects.get(context.id);
        if (!project) return NONE;
        const title = `${project.title}${project.number ? ` (مشروع رقم ${project.number})` : ''}`;
        const text = lines([
          `مشروع في بنك المشاريع: ${title}`,
          project.companyName && `الشركة: ${project.companyName}`,
          project.sector && `القطاع: ${project.sector.name}`,
          project.stage && `المرحلة: ${project.stage.name}`,
          project.isGolden && 'مشروع ذهبي يحمل علامة V.',
          project.excerpt && `نبذة: ${project.excerpt}`,
          // Before the long description: the cut at CONTEXT_TEXT_MAX takes the description's tail, never these.
          ...(await this.shownOnProject(context.id)),
          project.details && `الوصف:\n${project.details}`,
        ]);
        // The founder's free text can carry a phone, an e-mail or a link: never into a context.
        return { url: this.deps.projects.pageUrl(context.id) ?? '', title, focus: focus(title, stripContacts(text)) };
      }
      case 'news': {
        const item = this.deps.news.contextOf(context.id);
        if (!item) return NONE;
        // The source's own words only: original title, source name, the source's snippet.
        const text = lines([`العنوان الأصلي: ${item.title}`, `المصدر: ${item.source}`, item.snippet && `مقتطف المصدر: ${item.snippet}`]);
        return { url: item.url, title: item.title, focus: focus(item.title, text) };
      }
      case 'portal': {
        const portal = (await getHomeContent(this.deps.kv)).portals.find((entry) => entry.key === context.id);
        const title = `${PORTAL_TITLES[context.id]} — ${APP}`;
        return { url: '', title, focus: focus(PORTAL_TITLES[context.id], lines([portal?.title, portal?.subtitle, PORTAL_NOTES[context.id]])) };
      }
      case 'service': {
        const service = (await getServicesContent(this.deps.kv)).services.find((entry) => entry.key === context.id);
        if (!service) return NONE;
        // Owner (2026-11-02): a WhatsApp-handled service carries its request number, so the brain can
        // hand it over when the member asks to order (e.g. Momentum's own number).
        const phone = service.action.type === 'whatsapp' ? service.action.phone : null;
        const text = lines([`خدمة: ${service.title}`, service.summary, service.detail, service.priceLabel && `السعر: ${service.priceLabel}`, service.memberLabel && `للأعضاء: ${service.memberLabel}`, ...optionLines(service), service.access === 'member' && 'الخدمة للأعضاء المشتركين.', phone && `للطلب عبر واتساب: ${phone}`]);
        return { url: service.infoUrl ?? '', title: `خدمة ${service.title} — ${APP}`, focus: focus(service.title, text) };
      }
      case 'post': {
        const post = await this.deps.posts?.get(context.id);
        if (!post || post.status !== 'published') return NONE;
        const event = post.kind === 'event' && post.event ? lines([post.event.date && `الموعد: ${post.event.date}`, post.event.place && `المكان: ${post.event.place}`, post.event.onlineUrl && 'يُبث عبر الإنترنت أيضًا.']) : '';
        return { url: '', title: `${post.title} — رسائل الإدارة`, focus: focus(post.title, lines([post.kind === 'event' ? `فعالية من إدارة النادي: ${post.title}` : `رسالة من إدارة النادي: ${post.title}`, event, post.body])) };
      }
      case 'video': {
        const video = await this.deps.videos?.get(context.id);
        if (!video) return NONE;
        return { url: video.url, title: `${video.title} — مكتبة الفيديو`, focus: focus(video.title, lines([`فيديو من قناة نادي المستثمرين: ${video.title}`, video.blurb, clip(stripContacts(video.description), 1500)])) };
      }
      case 'screen':
        return this.screen(context.id, focus);
    }
  }

  /**
   * M201 (owner: an advisor button on every project): what the member reads on the project's screen besides the
   * founder's text — the members' stars and «ملخص المستشار» as the app last showed it (the stored brief: public
   * fields only, never built or worded here). The caller strips contact data from the whole text (rule 4).
   * Never throws: a missing or unreadable brief costs its lines only.
   */
  private async shownOnProject(id: number): Promise<string[]> {
    const rows: string[] = [];
    const rating = this.deps.ratingOf?.(id);
    if (rating && rating.stars !== null && rating.count > 0) rows.push(`تقييم الأعضاء: ${rating.stars} من 5 (عدد التقييمات: ${rating.count})`);
    try {
      const brief = await storedBrief(this.deps.kv, id);
      if (!brief || typeof brief.summary !== 'string') return rows;
      const list = (heading: string, entries: string[]): string[] => (entries.length ? [heading, ...entries.map((entry) => `• ${entry}`)] : []);
      const block = lines([
        'ملخص المستشار المعروض للعضو في شاشة المشروع:',
        brief.summary,
        ...(brief.table ?? []).map((row) => `• ${row.label}: ${row.value}`),
        brief.stage?.estimated && `المرحلة بتقدير المستشار من وصف المشروع: ${brief.stage.label}`,
        ...list('نقاط القوة:', brief.strengths ?? []),
        ...list('مخاطر تستحق الانتباه:', brief.risks ?? []),
        ...list('مشاريع منافسة من بنك المشاريع:', (brief.competitors ?? []).map((rival) => `${rival.title}${rival.sector ? ` (${rival.sector})` : ''}: ${rival.why}`)),
      ]);
      rows.push(block.slice(0, BRIEF_TEXT_MAX));
    } catch {
      // The context goes without the brief.
    }
    return rows;
  }

  private async screen(id: string, focus: (title: string, text: string) => HubFocus): Promise<ResolvedContext> {
    const done = (title: string, text: string): ResolvedContext => ({ url: '', title: `${title} — ${APP}`, focus: focus(title, text) });
    const { kv } = this.deps;
    switch (id) {
      case 'membership': {
        // Benefits only: the store shows the price at purchase, and web prices never enter the app (rule 3).
        const content = await getMembershipContent(kv);
        return done(content.title, lines([content.subtitle, content.intro, ...content.groups.flatMap((group) => [`${group.title}${group.comingSoon ? ' (قريبًا)' : ''}:`, ...group.items.map((item) => `• ${item.text}`)])]));
      }
      case 'golden': {
        const content = await getGoldenContent(kv);
        const rows = [content.umbrella, ...content.companies].map((company) => `• ${company.name}${company.tagline ? `: ${company.tagline}` : ''}${company.valuationSarMillions ? ` (تقييم ${company.valuationSarMillions} مليون ريال)` : ''}`);
        return done(content.title, lines([content.intro, ...rows, content.disclaimer]));
      }
      case 'services': {
        const content = await getServicesContent(kv);
        return done(content.title, lines([content.intro, ...content.services.map((service) => `• ${service.title}: ${service.summary}`)]));
      }
      case 'hq': {
        const content = await getHqContent(kv);
        return done(content.title, lines([content.intro, content.address, `ساعات الاستقبال: من ${content.hours.open} إلى ${content.hours.close}`, ...content.facilities.map((entry) => `• ${entry}`), ...content.rules.map((entry) => `• ${entry}`)]));
      }
      case 'markets': {
        // M179: the live quotes the member sees, with the feed's own numbers and its delay — facts only, no forecasts.
        const answer = await this.deps.markets?.quotes();
        if (!answer?.quotes.length) return done('الأسواق', 'شاشة الأسواق: أسعار الأسهم السعودية والذهب والفضة والنفط والعملات والعملات الرقمية. الأسعار غير متاحة لحظيًا.');
        const rows = answer.quotes.map((quote) => `• ${quote.label}: ${quote.price} ${quote.unit} (${quote.changePct >= 0 ? '+' : ''}${quote.changePct}% عن الإغلاق السابق)${quote.delayedMin ? ` — البيانات متأخرة ${quote.delayedMin} دقيقة` : ''}`);
        return done('الأسواق', lines([`شاشة الأسواق: الأسعار الحية من ${answer.source}، تتجدد كل 30 ثانية. اشرح الحركة بأرقام الشاشة فقط، بلا توقعات ولا توصيات ولا وعود بعوائد، واذكر أن المعلومات للاطلاع فقط وليست توصية استثمارية.`, ...rows]));
      }
      case 'about': {
        const content = await getAboutContent(kv);
        return done('عن النادي', lines(content.sections.map((section) => section.title)));
      }
      case 'partners': {
        // M68: the program and the visible partners only — a member's personal code never enters the context.
        const partners = new PartnersService({ kv });
        const [settings, list] = await Promise.all([partners.settings(), partners.visible('ar')]);
        return done(settings.title, lines([settings.intro, settings.codeHint, ...list.map((partner) => `• ${partner.name}${partner.discount ? `: ${partner.discount}` : ''}`)]));
      }
      default: {
        const known = SCREENS[id];
        return known ? done(known.title, known.text) : { url: '', title: APP, focus: focus(APP, '') };
      }
    }
  }
}
