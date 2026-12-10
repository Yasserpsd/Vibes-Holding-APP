import { useEffect, useRef, useState, type FormEvent } from 'react';

import { api, ApiError, uploadFile, type Post, type PostAudience, type PostEvent, type PostInput, type PostKind, type PostNotice, MAX_AUDIENCE_MEMBERS, type PostLink, type PostMember, type PostGroup, type PostPaid, type PostPersona, type PostPollInput, type PostUnverifiedCount, type PostReach, type PostVideo, type UploadConfig, type Uploaded, type UploadKind } from './api';
import { formatNumber } from './format';
import { ChannelReach } from './sections/Reach';
import { capturePoster, DEFAULT_UPLOAD_CONFIG, fileProblem, megabytes, typedFile, typeNames } from './media';

type Props = { post: Post | null; isAdmin: boolean; onClose: (saved: Post | null) => void; /** M342: a new message opened from the members page starts with that selection's audience. */ startAudience?: PostAudience | null };

/** The club's three categories, in the owner's order and wording. */
export const PERSONA_LABELS: { key: PostPersona; label: string }[] = [
  { key: 'neutral', label: 'محايد' },
  { key: 'entrepreneur', label: 'رائد أعمال' },
  { key: 'investor', label: 'مستثمر' },
];

/** M310: «العضوية الشرفية» — chosen like a category; its members hear nothing that does not name it (M232). */
export const GROUP_LABELS: { key: PostGroup; label: string }[] = [...PERSONA_LABELS, { key: 'honorary', label: 'العضوية الشرفية' }];

export const personaLabel = (key: string): string => GROUP_LABELS.find((entry) => entry.key === key)?.label ?? key;

/** M273: the two payment states a message may be addressed to, in the owner's wording. */
export const PAID_LABELS: { key: PostPaid; label: string }[] = [
  { key: 'paid', label: 'مدفوع' },
  // M342 (owner, 2026-12-08): «لم يدفع» in its two halves, each with its own number; both chosen together is `unpaid`,
  // what the word always meant and what a message stored before still says.
  { key: 'never', label: 'لم يدفع أبدًا' },
  { key: 'expired', label: 'انتهت عضويتهم' },
  { key: 'unpaid', label: 'لم يدفع أبدًا أو انتهت عضويتهم' },
];
const PAID_CHIPS: PostPaid[] = ['paid', 'never', 'expired'];
/** Is this chip of the payment row lit? «لم يدفع أبدًا» and «انتهت عضويتهم» are both lit under `unpaid`. */
export const paidOn = (chip: PostPaid, held: PostPaid | null): boolean => chip === held || (held === 'unpaid' && (chip === 'never' || chip === 'expired'));
/** The payment state after a tap: the two halves of «لم يدفع» add up and let go one by one; «مدفوع» replaces them. */
export function paidAfter(chip: PostPaid, held: PostPaid | null): PostPaid | null {
  if (chip !== 'never' && chip !== 'expired') return chip;
  const on = (['never', 'expired'] as const).filter((half) => paidOn(half, held) !== (half === chip));
  return on.length === 2 ? 'unpaid' : (on[0] ?? null);
}
export const paidLabel = (key: PostPaid): string => PAID_LABELS.find((entry) => entry.key === key)?.label ?? key;

/**
 * M273: an audience as its two filters — payment and category (empty = all categories); null for a list of named
 * members. M275: or the Success Partners alone. M310: several groups at once, «العضوية الشرفية» among them.
 */
export function audienceSegment(audience: PostAudience): { paid: PostPaid | null; groups: PostGroup[]; partners: boolean } | null {
  if (audience.type === 'all') return { paid: null, groups: [], partners: false };
  if (audience.type === 'persona') return { paid: audience.paid ?? null, groups: [audience.persona], partners: false };
  if (audience.type === 'groups') return { paid: audience.paid ?? null, groups: audience.groups, partners: false };
  if (audience.type === 'paid') return { paid: audience.paid, groups: [], partners: false };
  if (audience.type === 'partners') return { paid: null, groups: [], partners: true };
  return null;
}
/** One category alone is still saved as before (installed builds and older rows know it); several, or the honorary group, as `groups`. */
const segmentAudience = (paid: PostPaid | null, groups: PostGroup[]): PostAudience => {
  const ordered = GROUP_LABELS.map((entry) => entry.key).filter((key) => groups.includes(key));
  const [only] = ordered;
  if (ordered.length === 1 && only && only !== 'honorary') return { type: 'persona', persona: only, ...(paid ? { paid } : {}) };
  if (ordered.length) return { type: 'groups', groups: ordered, ...(paid ? { paid } : {}) };
  return paid ? { type: 'paid', paid } : { type: 'all' };
};

/**
 * M296: the ready wording of the reminder for the accounts whose number is not proven on WhatsApp. It fills an empty
 * message only, and the owner edits it like any other; the member reads it inside the app (Arabic or English, as his
 * app runs), while WhatsApp itself carries the approved notice's own fixed sentence.
 */
const UNVERIFIED_DEFAULT = {
  title: 'توثيق رقم جوالك على واتساب',
  body: 'نأمل منك توثيق رقم جوالك على واتساب لإتمام الدخول إلى حسابك في Investors Club. افتح التطبيق، واطلب رمز التحقق، ثم أدخل الرمز الذي يصلك على واتساب. تستغرق الخطوة أقل من دقيقة، وهي لحماية حسابك وضمان وصول إشعارات النادي إليك.',
  enTitle: 'Verify your mobile number on WhatsApp',
  enBody: 'Please verify your mobile number on WhatsApp to complete access to your Investors Club account. Open the app, request the verification code, then enter the code you receive on WhatsApp. It takes less than a minute, and it protects your account and ensures the club’s notifications reach you.',
};

/** M296: what the owner confirms before a reminder leaves — the figures as the server counted them this minute. */
export function unverifiedConfirm(count: PostUnverifiedCount): string {
  const lines = [count.ready > 0 ? `إرسال تذكير واتساب إلى ${formatNumber(count.ready)} حسابًا لم يوثّق رقمه؟` : 'لا يوجد الآن رقم يُرسل إليه تذكير واتساب. نشر الرسالة داخل التطبيق فقط؟'];
  if (count.held > 0) lines.push(`لا تُرسل إلى ${formatNumber(count.held)} لأن تذكيرًا وصلهم خلال آخر ${formatNumber(count.days)} أيام.`);
  if (count.unreachable > 0) lines.push(`بلا رقم يصله واتساب: ${formatNumber(count.unreachable)}.`);
  if (count.ready > 0) lines.push('الرسائل تُحتسب على حساب واتساب، ولا يمكن التراجع بعد الإرسال.');
  return lines.join('\n');
}

/** M296: the reminder's figures under the audience — read, never typed. */
function UnverifiedReach({ reach }: { reach: PostReach }) {
  const count = reach.unverified;
  if (!count) return <p className="reach warn" aria-live="polite">تعذّر حساب غير الموثّقين الآن. أعد المحاولة بعد قليل.</p>;
  if (count.accounts === 0) return <p className="reach warn" aria-live="polite">لا يوجد الآن حساب رقمه غير موثّق على واتساب.</p>;
  return (
    <div aria-live="polite">
      <p className="reach">{`حسابات رقمها غير موثّق على واتساب: ${formatNumber(count.accounts)} · الأجهزة التي يصلها الإشعار: ${formatNumber(reach.devices)}`}</p>
      <p className="reach">{`تصل رسالة واتساب الآن إلى: ${formatNumber(count.ready)}`}</p>
      {count.held > 0 ? <p className="reach muted">{`لا تُرسل إلى ${formatNumber(count.held)} لأن تذكيرًا وصلهم خلال آخر ${formatNumber(count.days)} أيام.`}</p> : null}
      {count.unreachable > 0 ? <p className="reach muted">{`بلا رقم يصله واتساب: ${formatNumber(count.unreachable)}.`}</p> : null}
      {!count.whatsapp ? <p className="reach warn">واتساب غير مفعّل على هذا الخادم: تصل الرسالة داخل التطبيق فقط.</p> : count.night ? <p className="reach warn">الوقت الآن بين 10 مساءً و8 صباحًا بتوقيت الرياض: لا يُرسل التذكير الآن. جدوِله لوقت آخر.</p> : null}
    </div>
  );
}

/**
 * M273: before sending, who this audience reaches right now — accounts that read it in the app and devices that hear
 * its notification. Asked again a moment after every change; an answer is shown only for the choice it belongs to.
 */
function AudienceReach({ audience }: { audience: PostAudience }) {
  const key = JSON.stringify(audience);
  const empty = audience.type === 'members' && audience.members.length === 0;
  const [answer, setAnswer] = useState<{ key: string; reach: PostReach | null } | null>(null);
  useEffect(() => {
    if (empty) return undefined;
    let live = true;
    const timer = window.setTimeout(() => {
      api.postReach(JSON.parse(key) as PostAudience).then(
        (reach) => live && setAnswer({ key, reach }),
        () => live && setAnswer({ key, reach: null }),
      );
    }, 250);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [key, empty]);
  if (empty) return null;
  if (answer?.key !== key) return <p className="reach muted" aria-live="polite">جارٍ حساب من تصلهم الرسالة…</p>;
  const reach = answer.reach;
  // M296: the reminder for the unproven numbers has its own figures (a failed count is said, never hidden).
  if (audience.type === 'unverified') return <UnverifiedReach reach={reach ?? { members: null, devices: 0, unverified: null }} />;
  if (!reach) return null;
  const devices = `الأجهزة التي يصلها الإشعار: ${formatNumber(reach.devices)}`;
  if (reach.members === 0) return <p className="reach warn" aria-live="polite">لا يوجد أحد في هذا الاختيار الآن.</p>;
  // M342: each channel's real reach, with the reason for whoever it leaves out — the send's own plan, counted now.
  if (reach.channels) return <div aria-live="polite"><ChannelReach channels={reach.channels} /></div>;
  return <p className="reach" aria-live="polite">{reach.members === null ? devices : `الحسابات التي تصلها الرسالة: ${formatNumber(reach.members)} · ${devices}`}</p>;
}
/** One row of the progress list. A failed row stays, with the reason, until the owner hides it. */
type Pending = { id: number; name: string; kind: UploadKind | 'cover' | 'square' | 'coverEn' | 'squareEn' | 'videoEn'; progress: number; error: string | null };

const MAX_IMAGES = 10;
/** M287: the WhatsApp notice types, in the owner's order; their words are Meta templates (server/scripts/m287-wa-templates.json). */
const NOTICE_CHIPS: [PostNotice, string][] = [
  ['message', 'رسالة من الإدارة'],
  ['meetup', 'ملتقى'],
  ['event', 'مؤتمر أو فعالية'],
  ['opportunity', 'فرصة أو مشروع جديد'],
  ['update', 'تحديث مهم'],
];
/** M312: where the WhatsApp notice's «افتح في التطبيق» button lands (server POST_LINK_TARGETS); '' = the message itself. */
const LINK_TARGETS: [string, string][] = [
  ['', 'الرسالة نفسها'],
  ['inbox', 'صندوق الوارد'],
  ['persona', 'تغيير الفئة'],
  ['membership', 'العضوية'],
  ['profile-edit', 'تعديل البيانات الشخصية'],
  ['projects', 'بنك المشاريع'],
  ['advisor', 'المستشار'],
  ['agenda', 'الفعاليات'],
  ['meetups', 'الملتقيات'],
  ['workshops', 'الورش'],
  ['services', 'الخدمات'],
  ['hq', 'مقر النادي'],
  ['directory', 'دليل الأعضاء'],
  ['card', 'بطاقة العضوية'],
  ['affiliate', 'برنامج المسوّقين'],
  ['invite', 'دعوة صديق'],
  ['contact', 'راسل الإدارة'],
  ['notification-settings', 'إعدادات الإشعارات'],
  ['phone-confirm', 'توثيق رقم الجوال'],
];
const POSTER_UPLOAD_TIMEOUT_MS = 30_000;
const isHttp = (value: string) => /^https?:\/\/\S+$/i.test(value.trim());
const RIYADH_OFFSET_MS = 3 * 3_600_000;

/** A stored event date as the two inputs show it: the day, and the Riyadh hour when the post carries one. */
function eventFields(event: PostEvent | null | undefined): { day: string; time: string } {
  const date = event?.date ?? '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) return { day: date, time: '' };
  const at = Date.parse(date);
  if (Number.isNaN(at)) return { day: '', time: '' };
  const riyadh = new Date(at + RIYADH_OFFSET_MS).toISOString();
  return { day: riyadh.slice(0, 10), time: riyadh.slice(11, 16) };
}

/**
 * Uploads the poster frame. Never rejects and never hangs: a failed, cancelled or stalled poster answers null,
 * so a small optional image cannot hold the save back or force the owner to cancel a finished video.
 */
function sendPoster(frame: Blob, signal: AbortSignal): Promise<string | null> {
  return new Promise((resolve) => {
    const limit = new AbortController();
    const stop = () => {
      window.clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      limit.abort();
      resolve(null);
    };
    const timer = window.setTimeout(stop, POSTER_UPLOAD_TIMEOUT_MS);
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) {
      stop();
      return;
    }
    uploadFile(new File([frame], 'poster.jpg', { type: 'image/jpeg' }), undefined, limit.signal)
      .then((result) => result.url, () => null)
      .then((url) => {
        window.clearTimeout(timer);
        signal.removeEventListener('abort', stop);
        resolve(url);
      });
  });
}

type MemberHit = { id: number; name: string; email: string; persona: string };

/**
 * M29 + M238: the «أعضاء محددون» picker — a small search over the hub accounts; every pick joins the list
 * (one member or up to MAX_AUDIENCE_MEMBERS), and each chosen name leaves it with its ✕.
 */
function MemberPicker({ chosen, onChange }: { chosen: PostMember[]; onChange: (members: PostMember[]) => void }) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<MemberHit[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const full = chosen.length >= MAX_AUDIENCE_MEMBERS;

  async function search() {
    const term = q.trim();
    if (term.length < 2) {
      setNote('اكتب حرفين على الأقل من الاسم أو البريد.');
      return;
    }
    setBusy(true);
    setNote(null);
    try {
      const result = await api.accounts({ q: term, page: 1, perPage: 8 });
      setHits(result.items.map((item) => ({ id: item.id, name: item.name, email: item.email, persona: item.persona })));
    } catch (failure) {
      setNote(failure instanceof ApiError ? failure.message : 'تعذر البحث عن الأعضاء.');
    } finally {
      setBusy(false);
    }
  }

  const add = (hit: MemberHit) => {
    if (full || chosen.some((member) => member.contactId === hit.id)) return;
    onChange([...chosen, { contactId: hit.id, name: hit.name || hit.email }]);
  };

  return (
    <>
      {chosen.length ? (
        <div className="member-chosen">
          <ul className="member-chips">
            {chosen.map((member) => (
              <li key={member.contactId}>
                <strong>{member.name || `عضو #${member.contactId}`}</strong>
                <button type="button" aria-label={`إزالة ${member.name || `عضو #${member.contactId}`}`} onClick={() => onChange(chosen.filter((other) => other.contactId !== member.contactId))}>✕</button>
              </li>
            ))}
          </ul>
          <p className="muted member-count">
            {chosen.length === 1 ? 'تم اختيار عضو واحد' : chosen.length === 2 ? 'تم اختيار عضوين' : `تم اختيار ${chosen.length} ${chosen.length <= 10 ? 'أعضاء' : 'عضوًا'}`} من {MAX_AUDIENCE_MEMBERS} كحد أقصى
            {chosen.length > 1 ? <button className="link" type="button" onClick={() => onChange([])}>إزالة الكل</button> : null}
          </p>
        </div>
      ) : null}
      {full ? (
        <p className="muted hint">اكتمل الحد الأقصى ({MAX_AUDIENCE_MEMBERS} عضوًا). لعدد أكبر استخدم «حسب الفئة».</p>
      ) : (
        <div className="link-add">
          <input
            placeholder={chosen.length ? 'أضف عضوًا آخر: ابحث بالاسم أو البريد أو الجوال' : 'ابحث بالاسم أو البريد أو الجوال'}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              void search();
            }}
          />
          <button type="button" disabled={busy} onClick={() => void search()}>{busy ? '…' : 'بحث'}</button>
        </div>
      )}
      {note ? <p className="error" role="alert">{note}</p> : null}
      {hits && !full ? (
        hits.length ? (
          <ul className="member-hits">
            {hits.map((hit) => {
              const added = chosen.some((member) => member.contactId === hit.id);
              return (
                <li key={hit.id}>
                  <button type="button" disabled={added} onClick={() => add(hit)}>
                    <strong>{hit.name || hit.email}</strong>
                    <span className="muted"> · {personaLabel(hit.persona) || 'محايد'} · {hit.email}{added ? ' · تمت إضافته' : ''}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="muted">لا نتائج لهذا البحث.</p>
        )
      ) : null}
    </>
  );
}

/** New post or edit. Images and one video are picked from the device and uploaded; an image link and a YouTube link stay possible. */
export function PostEditor({ post, isAdmin, onClose, startAudience }: Props) {
  const [title, setTitle] = useState(post?.title ?? '');
  const [body, setBody] = useState(post?.body ?? '');
  // M43: the post's English — AI writes it at save; a hand edit here wins for good.
  const [enTitle, setEnTitle] = useState(post?.en?.title ?? '');
  const [enBody, setEnBody] = useState(post?.en?.body ?? '');
  // M351 (owner: «ارفع صورة عربي وصورة انجليزي… وفيديو عربي وفيديو انجليزي»): the English reader's own cover, square
  // picture and video. Each one left empty = the Arabic one is shown.
  const [enCover, setEnCover] = useState<string | null>(post?.enMedia?.cover ?? null);
  const [enSquare, setEnSquare] = useState<string | null>(post?.enMedia?.square ?? null);
  const [enVideoFile, setEnVideoFile] = useState<PostVideo | null>(post?.enMedia?.video ?? null);
  const [enVideo, setEnVideo] = useState(post?.enMedia?.youtubeId ?? '');
  const [enNote, setEnNote] = useState<string | null>(null);
  const enCoverInput = useRef<HTMLInputElement>(null);
  const enSquareInput = useRef<HTMLInputElement>(null);
  const enVideoInput = useRef<HTMLInputElement>(null);
  const [links, setLinks] = useState<PostLink[]>(post?.links ?? []);
  // Uploaded images and pasted links live side by side: both are just URLs, in display order.
  // M278: the cover is its own field. An older post (no `cover` key) showed its first image as the cover, so it opens that way.
  const legacy = post !== null && post !== undefined && post.cover === undefined;
  const [cover, setCover] = useState<string | null>(legacy ? (post.images[0] ?? null) : (post?.cover ?? null));
  const [coverNote, setCoverNote] = useState<string | null>(null);
  const [coverDrag, setCoverDrag] = useState(false);
  const coverInput = useRef<HTMLInputElement>(null);
  // M349: the square picture of the app's list tile. Without one the app crops the cover, and the box previews that crop.
  const [square, setSquare] = useState<string | null>(post?.square ?? null);
  const [squareNote, setSquareNote] = useState<string | null>(null);
  const [squareDrag, setSquareDrag] = useState(false);
  /** True when the chosen picture is clearly not 1:1 (read from the picture itself once it loads). */
  const [squareOff, setSquareOff] = useState(false);
  const squareInput = useRef<HTMLInputElement>(null);
  const [images, setImages] = useState<string[]>(legacy ? post.images.slice(1) : (post?.images ?? []));
  const [videoFile, setVideoFile] = useState<PostVideo | null>(post?.video ?? null);
  // The server stores the YouTube id and accepts a bare id back, so an edit starts from it.
  const [video, setVideo] = useState(post?.youtubeId ?? '');
  const [pinned, setPinned] = useState(post?.pinned ?? false);
  // M287: what the WhatsApp notice calls the message; null = by the kind (an event invites, the rest is a message).
  const [notice, setNotice] = useState<PostNotice | null>(post?.notice ?? null);
  const [linkTo, setLinkTo] = useState<string>(post?.linkTo ?? '');
  // M29: who reads the message — everyone, one category, or one member. Only admins retarget.
  const [audience, setAudience] = useState<PostAudience>(() => {
    const saved = post?.audience ?? startAudience ?? { type: 'all' };
    // M238: a message saved for one member opens as a list of one, so more members can be added.
    return saved.type === 'member' ? { type: 'members', members: [{ contactId: saved.contactId, name: saved.name }] } : saved;
  });
  const segment = audienceSegment(audience);
  // Each row changes its own filter over the latest choice, so two quick taps never undo each other.
  const pickPaid = (paid: PostPaid | null) => setAudience((now) => segmentAudience(paid, audienceSegment(now)?.groups ?? []));
  // M310: each group chip toggles; «الكل» clears them. Leaving the Success Partners starts from no group.
  const toggleGroup = (group: PostGroup | null) =>
    setAudience((now) => {
      const was = audienceSegment(now);
      const groups = was && !was.partners ? was.groups : [];
      return segmentAudience(was?.paid ?? null, group === null ? [] : groups.includes(group) ? groups.filter((key) => key !== group) : [...groups, group]);
    });
  const onlyHonorary = segment !== null && segment.groups.length === 1 && segment.groups[0] === 'honorary';
  // An event is a post with a date and a place: the websites' feed and the assistant hear it like any other post.
  const [kind, setKind] = useState<PostKind>(post?.kind ?? 'post');
  const [eventDay, setEventDay] = useState(() => eventFields(post?.event).day);
  const [eventTime, setEventTime] = useState(() => eventFields(post?.event).time);
  const [place, setPlace] = useState(post?.event?.place ?? '');
  const [onlineUrl, setOnlineUrl] = useState(post?.event?.onlineUrl ?? '');
  // M31: the poll's options (kept ids let votes survive an edit), closing moment and results switch.
  const [pollOptions, setPollOptions] = useState<{ id?: string; label: string }[]>(() => (post?.poll?.options.length ? post.poll.options.map((option) => ({ ...option })) : [{ label: '' }, { label: '' }]));
  const [pollDay, setPollDay] = useState(() => eventFields(post?.poll?.closesAt ? { date: post.poll.closesAt, place: '', onlineUrl: null } : null).day);
  const [pollTime, setPollTime] = useState(() => eventFields(post?.poll?.closesAt ? { date: post.poll.closesAt, place: '', onlineUrl: null } : null).time);
  const [resultsVisible, setResultsVisible] = useState(post?.poll?.resultsVisible ?? true);
  // M232: a popup's last day; empty = it shows until it is unpublished.
  const [popupDay, setPopupDay] = useState(() => eventFields(post?.popup?.until ? { date: post.popup.until, place: '', onlineUrl: null } : null).day);
  // M296: «غير الموثّقين على واتساب» — a plain message; the ready wording fills it only while nothing is written yet.
  const pickUnverified = () => {
    setAudience({ type: 'unverified' });
    setKind('post');
    setNotice(null);
    if (title.trim() || body.trim() || enTitle.trim() || enBody.trim()) return;
    setTitle(UNVERIFIED_DEFAULT.title);
    setBody(UNVERIFIED_DEFAULT.body);
    setEnTitle(UNVERIFIED_DEFAULT.enTitle);
    setEnBody(UNVERIFIED_DEFAULT.enBody);
  };
  // M293: «نشر الآن» or «جدولة» — a day and a Riyadh hour, and the notices that go out with the publish.
  const savedSchedule = post && post.status !== 'published' ? (post.schedule ?? null) : null;
  const [timing, setTiming] = useState<'now' | 'later'>(savedSchedule ? 'later' : 'now');
  const [scheduleDay, setScheduleDay] = useState(() => eventFields(savedSchedule ? { date: savedSchedule.at, place: '', onlineUrl: null } : null).day);
  const [scheduleTime, setScheduleTime] = useState(() => eventFields(savedSchedule ? { date: savedSchedule.at, place: '', onlineUrl: null } : null).time);
  const [schedulePush, setSchedulePush] = useState(savedSchedule?.push ?? true);
  const [scheduleWhatsapp, setScheduleWhatsapp] = useState(savedSchedule?.whatsapp ?? true);
  // A poll and a popup carry a closing date of their own and are published by hand.
  const canSchedule = post?.status !== 'published' && (kind === 'post' || kind === 'event');
  const later = canSchedule && timing === 'later';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [config, setConfig] = useState<UploadConfig>(DEFAULT_UPLOAD_CONFIG);
  const [uploads, setUploads] = useState<Pending[]>([]);
  const [imageNotes, setImageNotes] = useState<string[]>([]);
  const [videoNote, setVideoNote] = useState<string | null>(null);
  const [linkDraft, setLinkDraft] = useState<string | null>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const videoInput = useRef<HTMLInputElement>(null);
  // M177 (owner): a photo or video dropped INTO the text — its link sits on its own line where the cursor was.
  const bodyInput = useRef<HTMLTextAreaElement>(null);
  const inlineInput = useRef<HTMLInputElement>(null);
  const [inlineNote, setInlineNote] = useState<string | null>(null);
  const controllers = useRef(new Map<number, AbortController>());
  const nextId = useRef(1);
  // Every batch of picked images waits for the one before it, so images land in the order they were picked.
  const imageChain = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    let alive = true;
    // A failed load keeps the defaults: the server checks every file again when the ticket is asked for.
    api.uploadsConfig().then((loaded) => (alive ? setConfig(loaded) : undefined)).catch(() => undefined);
    const running = controllers.current;
    return () => {
      alive = false;
      // Leaving the editor stops every transfer, queued or running.
      running.forEach((controller) => controller.abort());
    };
  }, []);

  const pendingImages = uploads.filter((item) => item.kind === 'image' && !item.error).length;
  const pendingVideo = uploads.some((item) => item.kind === 'video' && !item.error);
  const pendingCover = uploads.some((item) => item.kind === 'cover' && !item.error);
  const pendingSquare = uploads.some((item) => item.kind === 'square' && !item.error);
  const pendingEnVideo = uploads.some((item) => item.kind === 'videoEn' && !item.error);
  const pendingEnglish = pendingEnVideo || uploads.some((item) => (item.kind === 'coverEn' || item.kind === 'squareEn') && !item.error);
  const uploading = pendingImages > 0 || pendingVideo || pendingCover || pendingSquare || pendingEnglish;
  const room = MAX_IMAGES - images.length - pendingImages;

  const patchUpload = (id: number, patch: Partial<Pending>) => setUploads((current) => current.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  const dropUpload = (id: number) => {
    controllers.current.delete(id);
    setUploads((current) => current.filter((item) => item.id !== id));
  };
  const cancelUpload = (id: number) => {
    controllers.current.get(id)?.abort();
    dropUpload(id);
  };

  function enqueue(file: File, kind: Pending['kind']) {
    const id = nextId.current++;
    const controller = new AbortController();
    controllers.current.set(id, controller);
    setUploads((current) => [...current, { id, name: file.name, kind, progress: 0, error: null }]);
    return { id, signal: controller.signal };
  }

  /** Runs one transfer and keeps its row in step. Null when it failed (the row shows why) or was cancelled (the row is gone). */
  async function send(id: number, file: File, signal: AbortSignal): Promise<Uploaded | null> {
    try {
      return await uploadFile(file, (progress) => patchUpload(id, { progress }), signal);
    } catch (failure) {
      if (!signal.aborted) patchUpload(id, { error: failure instanceof ApiError ? failure.message : 'تعذر رفع الملف.' });
      return null;
    }
  }

  async function addImages(picked: File[]) {
    const notes: string[] = [];
    const accepted: File[] = [];
    let extra = false;
    for (const file of picked.map(typedFile)) {
      const problem = fileProblem(file, config.images);
      if (problem) notes.push(problem);
      else if (accepted.length < room) accepted.push(file);
      else extra = true;
    }
    if (extra) notes.push(`الحد الأقصى ${MAX_IMAGES} صور في المنشور، ولم تُضَف الصور الزائدة.`);
    setImageNotes(notes);
    const queue = accepted.map((file) => ({ file, ...enqueue(file, 'image') }));
    imageChain.current = imageChain.current.then(async () => {
      for (const { file, id, signal } of queue) {
        if (signal.aborted) continue;
        const done = await send(id, file, signal);
        if (!done) continue;
        dropUpload(id);
        setImages((current) => (current.length < MAX_IMAGES ? [...current, done.url] : current));
      }
    });
    await imageChain.current;
  }

  /** M278: one cover; a new pick replaces it. */
  async function addCover(picked: File) {
    const file = typedFile(picked);
    const problem = fileProblem(file, config.images);
    setCoverNote(problem);
    if (problem) return;
    const { id, signal } = enqueue(file, 'cover');
    const done = await send(id, file, signal);
    if (!done) return;
    dropUpload(id);
    setCover(done.url);
  }

  /** M349: one square picture for the app's list tile; a new pick replaces it. */
  async function addSquare(picked: File) {
    const file = typedFile(picked);
    const problem = fileProblem(file, config.images);
    setSquareNote(problem);
    if (problem) return;
    const { id, signal } = enqueue(file, 'square');
    const done = await send(id, file, signal);
    if (!done) return;
    dropUpload(id);
    setSquareOff(false);
    setSquare(done.url);
  }

  /** A content picture becomes the cover; the old cover takes its place among the pictures. */
  function makeCover(index: number) {
    const picked = images[index];
    setImages(cover ? images.map((url, at) => (at === index ? cover : url)) : images.filter((_, at) => at !== index));
    setCover(picked ?? null);
  }

  async function addVideo(picked: File) {
    const file = typedFile(picked);
    const problem = fileProblem(file, config.videos);
    setVideoNote(problem);
    if (problem) return;
    const { id, signal } = enqueue(file, 'video');
    // The poster frame is grabbed while the video travels. No frame, or a failed poster upload, only means no poster.
    const [done, frame] = await Promise.all([send(id, file, signal), capturePoster(file)]);
    if (!done) return;
    const poster = frame ? await sendPoster(frame, signal) : null;
    dropUpload(id);
    if (!signal.aborted) setVideoFile({ url: done.url, poster });
  }

  /** M351: one English picture (the cover or the square); a new pick replaces it. */
  async function addEnglishPicture(picked: File, slot: 'coverEn' | 'squareEn') {
    const file = typedFile(picked);
    const problem = fileProblem(file, config.images);
    setEnNote(problem);
    if (problem) return;
    const { id, signal } = enqueue(file, slot);
    const done = await send(id, file, signal);
    if (!done) return;
    dropUpload(id);
    if (slot === 'coverEn') setEnCover(done.url);
    else setEnSquare(done.url);
  }

  /** M351: the English video file, with its poster frame like the Arabic one. */
  async function addEnglishVideo(picked: File) {
    const file = typedFile(picked);
    const problem = fileProblem(file, config.videos);
    setEnNote(problem);
    if (problem) return;
    const { id, signal } = enqueue(file, 'videoEn');
    const [done, frame] = await Promise.all([send(id, file, signal), capturePoster(file)]);
    if (!done) return;
    const poster = frame ? await sendPoster(frame, signal) : null;
    dropUpload(id);
    if (!signal.aborted) setEnVideoFile({ url: done.url, poster });
  }

  /** M177: uploads one photo or video and puts its link on its own line at the cursor; the app shows it right there. */
  async function addInline(picked: File) {
    const file = typedFile(picked);
    const isVideo = file.type.startsWith('video/');
    const problem = fileProblem(file, isVideo ? config.videos : config.images);
    setInlineNote(problem);
    if (problem) return;
    const at = bodyInput.current?.selectionStart ?? body.length;
    const { id, signal } = enqueue(file, isVideo ? 'video' : 'image');
    const done = await send(id, file, signal);
    if (!done) return;
    dropUpload(id);
    setBody((current) => {
      const cut = Math.min(at, current.length);
      const before = current.slice(0, cut).replace(/[ \t]*$/, '');
      const after = current.slice(cut).replace(/^[ \t]*/, '');
      return `${before}${before && !before.endsWith('\n') ? '\n' : ''}${done.url}\n${after}`;
    });
  }

  function addImageLink() {
    const url = (linkDraft ?? '').trim();
    if (!isHttp(url)) {
      setImageNotes(['رابط الصورة يجب أن يبدأ بـ http أو https.']);
      return;
    }
    setImageNotes([]);
    setImages((current) => (current.length < MAX_IMAGES ? [...current, url] : current));
    setLinkDraft(null);
  }

  const moveImage = (index: number, step: -1 | 1) =>
    setImages((current) => {
      const next = [...current];
      const [moved] = next.splice(index, 1);
      if (moved === undefined || index + step < 0 || index + step >= current.length) return current;
      next.splice(index + step, 0, moved);
      return next;
    });

  /** M293: `schedule` saves the message unpublished with its time; `unschedule` cancels that time (a plain draft). */
  async function save(event: FormEvent, action: 'publish' | 'draft' | 'schedule' | 'unschedule') {
    event.preventDefault();
    const status: PostInput['status'] = action === 'publish' ? 'published' : 'draft';
    if (action === 'schedule' && (!scheduleDay || !scheduleTime)) {
      setError('اختر يوم النشر وساعته.');
      return;
    }
    if (uploading) {
      setError('انتظر حتى يكتمل رفع الملفات ثم احفظ.');
      return;
    }
    if (!title.trim()) {
      setError('اكتب العنوان أولًا.');
      return;
    }
    const cleanLinks = links.filter((link) => link.label.trim() || link.url.trim());
    // An image link typed but not yet added still counts, so it is not lost on save.
    const typedLink = (linkDraft ?? '').trim();
    const allImages = typedLink && images.length < MAX_IMAGES ? [...images, typedLink] : images;
    if (cleanLinks.some((link) => !link.label.trim() || !isHttp(link.url)) || allImages.some((url) => !isHttp(url))) {
      setError('كل رابط يحتاج عنوانًا ويبدأ بـ http أو https.');
      return;
    }
    if (kind === 'event' && !eventDay) {
      setError('اكتب موعد الفعالية.');
      return;
    }
    if (kind === 'event' && onlineUrl.trim() && !isHttp(onlineUrl)) {
      setError('رابط الحضور عن بُعد يجب أن يبدأ بـ http أو https.');
      return;
    }
    const cleanOptions = pollOptions.map((option) => ({ ...option, label: option.label.trim() })).filter((option) => option.label);
    if (kind === 'poll' && cleanOptions.length < 2) {
      setError('استفتاء يحتاج خيارين مكتوبين على الأقل.');
      return;
    }
    if (audience.type === 'members' && audience.members.length === 0) {
      setError('اختر عضوًا واحدًا على الأقل تصله الرسالة.');
      return;
    }
    // The hour is Riyadh time, where the club's events happen; a day alone stays a day.
    const eventInput: PostEvent | null = kind === 'event' ? { date: eventTime ? `${eventDay}T${eventTime}:00+03:00` : eventDay, place: place.trim(), onlineUrl: onlineUrl.trim() || null } : null;
    const pollInput: PostPollInput | null = kind === 'poll' ? { options: cleanOptions, closesAt: pollDay ? (pollTime ? `${pollDay}T${pollTime}:00+03:00` : pollDay) : null, resultsVisible } : null;
    const input: PostInput = { title: title.trim(), body: body.trim(), english: enTitle.trim() || enBody.trim() ? { title: enTitle.trim(), body: enBody.trim() } : null, englishMedia: { cover: enCover, square: enSquare, video: enVideo.trim() || null, videoFile: enVideoFile }, links: cleanLinks.map((link) => ({ label: link.label.trim(), url: link.url.trim() })), cover, square, images: allImages, video: video.trim() || null, videoFile, status, pinned: kind === 'popup' ? false : pinned, kind, event: eventInput, poll: pollInput, popup: kind === 'popup' ? { until: popupDay || null } : null, audience, notice: kind === 'popup' ? null : notice, linkTo: kind === 'popup' ? null : linkTo || null };
    // The hour is Riyadh time. A plain draft save says nothing about a schedule, so an edit keeps the one the message has.
    if (action === 'schedule') input.schedule = { at: `${scheduleDay}T${scheduleTime}:00+03:00`, push: schedulePush, whatsapp: scheduleWhatsapp };
    if (action === 'unschedule') input.schedule = null;
    // M296: a reminder leaves only after the owner saw how many numbers it reaches now and said yes. At night the
    // server refuses with its own sentence, so nothing is asked then.
    if (audience.type === 'unverified' && action === 'publish' && post?.status !== 'published') {
      setBusy(true);
      setError(null);
      const count = await api.postReach(audience).then((reach) => reach.unverified ?? null, () => null);
      setBusy(false);
      if (!count) {
        setError('تعذّر حساب غير الموثّقين الآن، فلم يُرسل شيء. أعد المحاولة بعد قليل.');
        return;
      }
      if (!count.night && !window.confirm(unverifiedConfirm(count))) return;
    }
    setBusy(true);
    setError(null);
    try {
      const saved = post ? await api.updatePost(post.id, input) : await api.createPost(input);
      onClose(saved.post);
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : 'حدث خطأ غير متوقع');
      setBusy(false);
    }
  }

  const setLink = (index: number, patch: Partial<PostLink>) => setLinks(links.map((link, at) => (at === index ? { ...link, ...patch } : link)));

  const progressRows = (kind: Pending['kind']) => {
    const rows = uploads.filter((item) => item.kind === kind);
    if (rows.length === 0) return null;
    return (
      <ul className="uploads">
        {rows.map((item) => (
          <li className="upload" key={item.id}>
            <span className="name" dir="auto">{item.name}</span>
            {item.error ? (
              <>
                <button className="link" type="button" onClick={() => dropUpload(item.id)}>إخفاء</button>
                <span className="error wide" role="alert">{item.error}</span>
              </>
            ) : (
              <>
                <span className="muted">
                  {item.progress >= 1 ? 'جارٍ الإنهاء…' : `${Math.round(item.progress * 100)}%`}
                  <button className="link" type="button" onClick={() => cancelUpload(item.id)}>إلغاء</button>
                </span>
                <progress className="wide" value={item.progress} max={1} />
              </>
            )}
          </li>
        ))}
      </ul>
    );
  };

  return (
    <div className="editor-shell">
      <header className="top">
        <strong>{post ? 'تعديل أداة تواصل' : 'أداة تواصل جديدة'}</strong>
        <button className="link" type="button" onClick={() => onClose(null)}>رجوع بدون حفظ</button>
      </header>
      <div className="page editor-layout">
        <form className="card editor" onSubmit={(event) => void save(event, post?.status === 'published' ? 'publish' : later ? 'schedule' : 'draft')}>
          <fieldset>
            <legend>نوع الأداة</legend>
            <div className="chips" role="group" aria-label="نوع الأداة">
              <button type="button" className={kind === 'post' ? 'chip on' : 'chip'} aria-pressed={kind === 'post'} onClick={() => setKind('post')}>رسائل الإدارة</button>
              <button type="button" className={kind === 'event' ? 'chip on' : 'chip'} aria-pressed={kind === 'event'} onClick={() => setKind('event')}>فعالية</button>
              {isAdmin ? (
                <button type="button" className={kind === 'poll' ? 'chip on' : 'chip'} aria-pressed={kind === 'poll'} onClick={() => setKind('poll')}>استفتاء</button>
              ) : null}
              <button type="button" className={kind === 'popup' ? 'chip on' : 'chip'} aria-pressed={kind === 'popup'} onClick={() => setKind('popup')}>بوب أب</button>
            </div>
            {kind === 'post' ? <p className="muted hint">تصل الرسالة إلى «بريد وارد» لدى كل عضو باسمه تلقائيًا: تبدأ بـ «الأستاذ/ [اسمه]،» في التطبيق وفي الإشعار، فلا تكتب الاسم بنفسك.</p> : null}
            {kind === 'popup' ? (
              <>
                <label>
                  يظهر حتى يوم (اختياري)
                  <input type="date" dir="ltr" value={popupDay} onChange={(e) => setPopupDay(e.target.value)} />
                </label>
                <p className="muted hint">يظهر البوب أب مرة واحدة لكل عضو عند فتح التطبيق: العنوان والنص، وصورة الغلاف، وأول رابط كزر. لا يُرسل معه إشعار ولا يظهر في المواقع. بدون تاريخ يبقى حتى تلغي نشره.</p>
              </>
            ) : null}
            {kind === 'poll' ? (
              <>
                <div className="poll-options">
                  {pollOptions.map((option, index) => (
                    <div className="pair" key={option.id ?? `new-${index}`}>
                      <input
                        placeholder={`الخيار ${index + 1}`}
                        value={option.label}
                        maxLength={140}
                        onChange={(e) => setPollOptions(pollOptions.map((entry, at) => (at === index ? { ...entry, label: e.target.value } : entry)))}
                      />
                      <button type="button" disabled={pollOptions.length <= 2} onClick={() => setPollOptions(pollOptions.filter((_, at) => at !== index))}>إزالة</button>
                    </div>
                  ))}
                </div>
                {pollOptions.length < 20 ? <button type="button" onClick={() => setPollOptions([...pollOptions, { label: '' }])}>إضافة خيار</button> : null}
                <div className="pair even">
                  <label>
                    يُغلق يوم (اختياري)
                    <input type="date" dir="ltr" value={pollDay} onChange={(e) => setPollDay(e.target.value)} />
                  </label>
                  <label>
                    الساعة بتوقيت الرياض (اختياري)
                    <input type="time" dir="ltr" value={pollTime} onChange={(e) => setPollTime(e.target.value)} />
                  </label>
                </div>
                <label className="check">
                  <input type="checkbox" checked={resultsVisible} onChange={(e) => setResultsVisible(e.target.checked)} />
                  يرى العضو النتائج بعد تصويته (وبعد الإغلاق). بدونها تبقى النتائج للوحة فقط.
                </label>
                <p className="muted hint">العضو يصوّت مرة واحدة وصوته نهائي لا يتغيّر. الاستفتاء داخل التطبيق فقط ولا يصل للمواقع، وحذف خيار يُسقط أصواته.</p>
              </>
            ) : null}
            {kind === 'event' ? (
              <>
                <div className="pair even">
                  <label>
                    موعد الفعالية
                    <input type="date" dir="ltr" value={eventDay} onChange={(e) => setEventDay(e.target.value)} required />
                  </label>
                  <label>
                    الساعة بتوقيت الرياض (اختياري)
                    <input type="time" dir="ltr" value={eventTime} onChange={(e) => setEventTime(e.target.value)} />
                  </label>
                </div>
                <label>
                  المكان
                  <input value={place} maxLength={200} placeholder="مقر النادي، الرياض" onChange={(e) => setPlace(e.target.value)} />
                </label>
                <label>
                  رابط الحضور عن بُعد (اختياري)
                  <input placeholder="https://" dir="ltr" value={onlineUrl} onChange={(e) => setOnlineUrl(e.target.value)} />
                </label>
                <p className="muted hint">عند النشر تظهر الفعالية في التطبيق وفي مواقع النادي، ويعرفها المستشار في اللحظة نفسها.</p>
              </>
            ) : null}
            {kind !== 'popup' && audience.type !== 'unverified' ? (
              <div className="chips" role="group" aria-label="نوع رسالة الواتس اب">
                <span className="muted">رسالة الواتس اب:</span>
                {NOTICE_CHIPS.map(([value, label]) => {
                  const on = (notice ?? (kind === 'event' ? 'event' : 'message')) === value;
                  return (
                    <button key={value} type="button" className={on ? 'chip on' : 'chip'} aria-pressed={on} onClick={() => setNotice(value)}>
                      {label}
                    </button>
                  );
                })}
              </div>
            ) : null}
            {kind !== 'popup' ? (
              <label>
                زر «افتح في التطبيق» في رسالة الواتس اب يفتح
                <select value={linkTo} onChange={(e) => setLinkTo(e.target.value)}>
                  {LINK_TARGETS.map(([value, label]) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </select>
              </label>
            ) : null}
          </fieldset>

          {isAdmin ? (
            <fieldset>
              <legend>الجمهور</legend>
              <div className="chips" role="group" aria-label="جمهور الرسالة">
                <button type="button" className={segment ? 'chip on' : 'chip'} aria-pressed={Boolean(segment)} onClick={() => setAudience(segment ? audience : { type: 'all' })}>حسب الفئة</button>
                <button type="button" className={audience.type === 'members' ? 'chip on' : 'chip'} aria-pressed={audience.type === 'members'} onClick={() => setAudience({ type: 'members', members: audience.type === 'members' ? audience.members : [] })}>أعضاء محددون</button>
                {/* M296: every account whose number is not proven on WhatsApp yet; its notice has rules of its own. */}
                <button type="button" className={audience.type === 'unverified' ? 'chip on' : 'chip'} aria-pressed={audience.type === 'unverified'} onClick={pickUnverified}>غير الموثّقين على واتساب</button>
              </div>
              {segment ? (
                <div className="audience-rows">
                  {/* M273: two filters over each other — payment, then category; «الكل» in both is everyone. */}
                  {/* M275: a Success Partner's membership is given, never paid, so the payment row does not apply. */}
                  {/* M310: the honorary members are given their membership — the payment row is for the categories. */}
                  {segment.partners || onlyHonorary ? null : (
                    <div className="audience-row">
                      <span className="muted">حالة الدفع</span>
                      <div className="chips" role="group" aria-label="حالة الدفع">
                        <button type="button" className={segment.paid === null ? 'chip on' : 'chip'} aria-pressed={segment.paid === null} onClick={() => pickPaid(null)}>الكل</button>
                        {PAID_CHIPS.map((key) => (
                          <button key={key} type="button" className={paidOn(key, segment.paid) ? 'chip on' : 'chip'} aria-pressed={paidOn(key, segment.paid)} onClick={() => pickPaid(paidAfter(key, segment.paid))}>{paidLabel(key)}</button>
                        ))}
                      </div>
                    </div>
                  )}
                  <div className="audience-row">
                    <span className="muted">الفئة</span>
                    <div className="chips" role="group" aria-label="الفئة">
                      <button type="button" className={segment.groups.length === 0 && !segment.partners ? 'chip on' : 'chip'} aria-pressed={segment.groups.length === 0 && !segment.partners} onClick={() => toggleGroup(null)}>الكل</button>
                      {GROUP_LABELS.map((entry) => (
                        <button key={entry.key} type="button" className={segment.groups.includes(entry.key) ? 'chip on' : 'chip'} aria-pressed={segment.groups.includes(entry.key)} onClick={() => toggleGroup(entry.key)}>{entry.label}</button>
                      ))}
                      <button type="button" className={segment.partners ? 'chip on' : 'chip'} aria-pressed={segment.partners} onClick={() => setAudience({ type: 'partners' })}>شركاء النجاح</button>
                    </div>
                  </div>
                </div>
              ) : null}
              {audience.type === 'members' ? (
                <MemberPicker
                  chosen={audience.members}
                  onChange={(members) => setAudience({ type: 'members', members })}
                />
              ) : null}
              <AudienceReach audience={audience} />
              {segment && !segment.partners ? <p className="muted hint">اختر فئة أو أكثر. «العضوية الشرفية» لا تصلها إلا الرسائل التي تختارها لها هنا، ولا تنطبق عليها حالة الدفع.</p> : null}
              {audience.type === 'partners' ? <p className="muted hint">«شركاء النجاح» = كل من يحمل عضوية شركاء النجاح الآن، أيًّا كانت فئته.</p> : null}
              {audience.type === 'unverified' ? <p className="muted hint">«غير الموثّقين» = كل حساب لم يوثّق رقمه على واتساب بعد. يقرأ العضو نصّك داخل التطبيق، ويصله على واتساب إشعار ثابت النص يطلب توثيق الرقم (وإشعار الحساب العام إلى أن تعتمد Meta قالب التوثيق): إشعار واحد لكل رقم كل أسبوع مهما تكرّر الإرسال، ولا يُرسل بين 10 مساءً و8 صباحًا.</p> : null}
              {audience.type === 'all' ? <p className="muted hint">«الكل» في الصفّين = للجميع: تظهر الرسالة لكل الأعضاء والزوار.</p> : null}
              {segment?.paid ? <p className="muted hint">«مدفوع» = عضويته السنوية سارية الآن. «لم يدفع أبدًا» = لم يشترك من قبل. «انتهت عضويتهم» = اشتركوا ثم انتهت عضويتهم. يمكن اختيار الاثنين معًا.</p> : null}
              <p className="muted hint">أصحاب العضوية الشرفية معزولون تمامًا: لا تصلهم رسائل الإدارة ولا البوب أب ولا إشعاراتها، أيًّا كانت فئتهم.</p>
              {audience.type !== 'all' ? <p className="muted hint">الرسالة الموجّهة تصل داخل التطبيق فقط إلى من وُجّهت إليهم، ولا تظهر في المواقع ولا يعرفها المستشار.</p> : null}
            </fieldset>
          ) : null}

          {/* M278: the cover is what members see first — on the card, at the top of the page and in the notification. */}
          <fieldset className="cover-zone">
            <legend>صورة الغلاف <span className="cover-tag">تظهر للأعضاء</span></legend>
            <div
              className={coverDrag ? 'cover-drop over' : 'cover-drop'}
              onDragOver={(e) => { e.preventDefault(); setCoverDrag(true); }}
              onDragLeave={() => setCoverDrag(false)}
              onDrop={(e) => { e.preventDefault(); setCoverDrag(false); const dropped = e.dataTransfer.files?.[0]; if (dropped) void addCover(dropped); }}
            >
              {cover ? (
                <img src={cover} alt="" referrerPolicy="no-referrer" />
              ) : (
                <button type="button" className="cover-empty" onClick={() => coverInput.current?.click()}>
                  <strong>اختر صورة الغلاف أو اسحبها هنا</strong>
                  <span className="muted">صورة عريضة بمقاس 16:9 تبدو أجمل</span>
                </button>
              )}
            </div>
            <input ref={coverInput} type="file" accept="image/*" hidden onChange={(e) => { const picked = e.target.files?.[0]; e.target.value = ''; if (picked) void addCover(picked); }} />
            {progressRows('cover')}
            {coverNote ? <p className="error" role="alert">{coverNote}</p> : null}
            {cover ? (
              <div className="actions">
                <button type="button" onClick={() => coverInput.current?.click()}>تغيير الغلاف</button>
                <button className="link" type="button" onClick={() => setCover(null)}>إزالة الغلاف</button>
              </div>
            ) : null}
            <p className="muted hint">يظهر أعلى صفحة الأداة وفي الإشعار، وفي قائمة التطبيق مقصوصًا من وسطه كمربع ما لم ترفع صورة مربعة. صور المحتوى تُضاف في قسم «صور داخل المحتوى».</p>
          </fieldset>

          {/* M349: the app lists the tools as square tiles, two per row — this is the tile's own picture. */}
          <fieldset className="cover-zone square-zone">
            <legend>صورة مربعة (تظهر في قائمة التطبيق) <span className="cover-tag">اختيارية</span></legend>
            <div className="square-row">
              <div
                className={squareDrag ? 'cover-drop square-drop over' : 'cover-drop square-drop'}
                onDragOver={(e) => { e.preventDefault(); setSquareDrag(true); }}
                onDragLeave={() => setSquareDrag(false)}
                onDrop={(e) => { e.preventDefault(); setSquareDrag(false); const dropped = e.dataTransfer.files?.[0]; if (dropped) void addSquare(dropped); }}
              >
                {square ? (
                  <img src={square} alt="" referrerPolicy="no-referrer" onLoad={(e) => { const { naturalWidth, naturalHeight } = e.currentTarget; setSquareOff(naturalWidth > 0 && naturalHeight > 0 && Math.abs(naturalWidth / naturalHeight - 1) > 0.05); }} />
                ) : cover ? (
                  <button type="button" className="square-auto" onClick={() => squareInput.current?.click()}>
                    <img src={cover} alt="" referrerPolicy="no-referrer" />
                    <span>قصّ تلقائي من الغلاف</span>
                  </button>
                ) : (
                  <button type="button" className="cover-empty" onClick={() => squareInput.current?.click()}>
                    <strong>اختر صورة مربعة أو اسحبها هنا</strong>
                    <span className="muted">مقاس 1:1، مثل 1080×1080</span>
                  </button>
                )}
              </div>
              <div className="square-side">
                <p className="muted hint">هذه هي الصورة التي يراها العضو في مربع الأداة داخل قائمة التطبيق (مربعان في كل صف). المقاس المتوقع 1:1، أي مربعة تمامًا، مثل 1080×1080.</p>
                <p className="muted hint">بدون صورة مربعة يقصّ التطبيق صورة الغلاف من وسطها لتصبح مربعة. صفحة الأداة نفسها تعرض الغلاف العريض كاملًا كما هو.</p>
                {square && squareOff ? <p className="warn" role="status">هذه الصورة ليست مربعة، وسيقصّها التطبيق من الوسط. الأفضل رفع صورة بمقاس 1:1.</p> : null}
                <div className="actions">
                  <button type="button" onClick={() => squareInput.current?.click()}>{square ? 'تغيير الصورة المربعة' : 'رفع صورة مربعة'}</button>
                  {square ? <button className="link" type="button" onClick={() => { setSquare(null); setSquareOff(false); }}>إزالة الصورة المربعة</button> : null}
                </div>
              </div>
            </div>
            <input ref={squareInput} type="file" accept="image/*" hidden onChange={(e) => { const picked = e.target.files?.[0]; e.target.value = ''; if (picked) void addSquare(picked); }} />
            {progressRows('square')}
            {squareNote ? <p className="error" role="alert">{squareNote}</p> : null}
          </fieldset>

          <label>
            العنوان
            <input value={title} maxLength={140} onChange={(e) => setTitle(e.target.value)} required />
          </label>
          <label>
            نص الرسالة
            <textarea ref={bodyInput} value={body} rows={8} maxLength={6000} onChange={(e) => setBody(e.target.value)} />
          </label>
          {/* M177 (owner: «أضيف صورة وبعدين أكمل كلام»): photos and videos inside the text itself. */}
          <div className="row-actions">
            <button type="button" onClick={() => inlineInput.current?.click()}>+ صورة أو فيديو داخل النص</button>
            <input ref={inlineInput} type="file" accept="image/*,video/*" hidden onChange={(e) => { const picked = e.target.files?.[0]; e.target.value = ''; if (picked) void addInline(picked); }} />
          </div>
          <p className="muted hint">ضع المؤشر في المكان المطلوب ثم أضف الصورة أو الفيديو — يظهر في التطبيق في نفس المكان وسط الكلام. يمكنك أيضًا لصق رابط يوتيوب في سطر مستقل.</p>
          {inlineNote ? <p className="error">{inlineNote}</p> : null}

          <fieldset>
            <legend>الروابط</legend>
            {links.map((link, index) => (
              <div className="pair" key={index}>
                <input placeholder="عنوان الزر" value={link.label} maxLength={80} onChange={(e) => setLink(index, { label: e.target.value })} />
                <input placeholder="https://" dir="ltr" value={link.url} onChange={(e) => setLink(index, { url: e.target.value })} />
                <button type="button" onClick={() => setLinks(links.filter((_, at) => at !== index))}>إزالة</button>
              </div>
            ))}
            {links.length < 8 ? <button type="button" onClick={() => setLinks([...links, { label: '', url: '' }])}>إضافة رابط</button> : null}
          </fieldset>

          {!config.durable ? <p className="warn">تنبيه: الملفات المرفوعة في هذه البيئة مؤقتة، وتختفي مع أول تحديث للخادم.</p> : null}

          <fieldset>
            <legend>صور داخل المحتوى ({images.length} من {MAX_IMAGES})</legend>
            {images.length > 0 ? (
              <ul className="thumbs">
                {images.map((url, index) => (
                  <li className="thumb" key={`${url}#${images.slice(0, index).filter((other) => other === url).length}`}>
                    <img src={url} alt="" referrerPolicy="no-referrer" loading="lazy" />
                    <span className="order">{index + 1}</span>
                    {/* Arrows are not mirrored by the browser: under RTL the earlier slot is to the right. */}
                    <div className="thumb-actions">
                      <button type="button" aria-label="تقديم الصورة" title="تقديم" disabled={index === 0} onClick={() => moveImage(index, -1)}>→</button>
                      <button type="button" aria-label="اجعلها الغلاف" title="اجعلها الغلاف" onClick={() => makeCover(index)}>★</button>
                      <button type="button" aria-label="إزالة الصورة" title="إزالة" onClick={() => setImages(images.filter((_, at) => at !== index))}>✕</button>
                      <button type="button" aria-label="تأخير الصورة" title="تأخير" disabled={index === images.length - 1} onClick={() => moveImage(index, 1)}>←</button>
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}
            {progressRows('image')}
            {imageNotes.map((note, index) => <p className="error" role="alert" key={index}>{note}</p>)}
            <input
              ref={imageInput}
              type="file"
              accept="image/*"
              multiple
              hidden
              onChange={(e) => {
                // Copy first: clearing the value (so the same file can be picked again) empties the live list.
                const files = Array.from(e.target.files ?? []);
                e.target.value = '';
                if (files.length > 0) void addImages(files);
              }}
            />
            {room > 0 ? (
              <div className="actions">
                <button className="pick" type="button" onClick={() => imageInput.current?.click()}>إضافة صور</button>
                {linkDraft === null ? <button className="link" type="button" onClick={() => setLinkDraft('')}>إضافة رابط صورة</button> : null}
              </div>
            ) : null}
            {linkDraft !== null && room > 0 ? (
              <div className="link-add">
                <input
                  placeholder="https://…/image.png"
                  dir="ltr"
                  value={linkDraft}
                  onChange={(e) => setLinkDraft(e.target.value)}
                  onKeyDown={(e) => {
                    // Enter here adds the link instead of submitting the whole post.
                    if (e.key !== 'Enter') return;
                    e.preventDefault();
                    addImageLink();
                  }}
                />
                <button type="button" onClick={addImageLink}>إضافة</button>
                <button className="link" type="button" onClick={() => setLinkDraft(null)}>إلغاء</button>
              </div>
            ) : null}
            <p className="muted hint">تظهر تحت النص بالترتيب، و★ تجعل الصورة غلافًا. حتى {MAX_IMAGES} صور، وحجم الصورة حتى {megabytes(config.images.maxBytes)} ميجابايت ({typeNames(config.images.types)}).</p>
          </fieldset>

          <fieldset hidden={kind === 'popup'}>
            <legend>الفيديو</legend>
            {videoFile ? (
              <div className="video-preview">
                {/* M189: a Bunny Stream video is HLS, which desktop browsers do not all play; the app does. */}
                {videoFile.url.includes('/media/stream/') ? (
                  <>
                    {videoFile.poster ? <img src={videoFile.poster} alt="" /> : null}
                    <p className="muted hint">تم رفع الفيديو بجودته الأصلية حتى 4K، ويُعرض في التطبيق بعد انتهاء المعالجة (دقائق حسب الطول).</p>
                  </>
                ) : (
                  <video src={videoFile.url} poster={videoFile.poster ?? undefined} controls playsInline preload="metadata" />
                )}
                <button type="button" onClick={() => setVideoFile(null)}>إزالة الفيديو</button>
              </div>
            ) : null}
            {progressRows('video')}
            {videoNote ? <p className="error" role="alert">{videoNote}</p> : null}
            <input
              ref={videoInput}
              type="file"
              accept={config.videos.types.join(',')}
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void addVideo(file);
              }}
            />
            {!videoFile && !pendingVideo ? (
              <div className="actions">
                <button className="pick" type="button" onClick={() => videoInput.current?.click()}>إضافة فيديو</button>
              </div>
            ) : null}
            <p className="muted hint">
              {config.stream
                ? `فيديو واحد بجودة حتى 4K، حجمه حتى ${Math.round(config.videos.maxBytes / 1024 ** 3)} جيجابايت (${typeNames(config.videos.types)}).`
                : `فيديو واحد حجمه حتى ${megabytes(config.videos.maxBytes)} ميجابايت (${typeNames(config.videos.types)}).`}
            </p>
            <label>
              فيديو يوتيوب (رابط)
              <input placeholder="https://youtu.be/…" dir="ltr" value={video} onChange={(e) => setVideo(e.target.value)} />
            </label>
          </fieldset>

          {/* M351: the English side of the tool as one block — its words, then its own pictures and video. */}
          <fieldset className="en-zone">
            <legend>النسخة الإنجليزية</legend>
            <p className="muted hint">العنوان والنص يُترجمان تلقائيًا عند الحفظ، وتعديلك لهما يثبّتهما. الصور والفيديو اختيارية: ما تتركه فارغًا تُعرض نسخته العربية نفسها لقرّاء الإنجليزية.</p>
            <label>
              العنوان بالإنجليزية
              <input dir="ltr" value={enTitle} maxLength={140} onChange={(e) => setEnTitle(e.target.value)} placeholder={post?.en ? '' : 'تُترجم تلقائيًا عند الحفظ'} />
            </label>
            <label>
              النص بالإنجليزية
              <textarea dir="ltr" value={enBody} rows={4} maxLength={6000} onChange={(e) => setEnBody(e.target.value)} placeholder={post?.en ? '' : 'تُترجم تلقائيًا عند الحفظ'} />
            </label>
            <div className="en-media">
              <div className="en-pic">
                <strong>الغلاف الإنجليزي</strong>
                <div className="cover-drop" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const dropped = e.dataTransfer.files?.[0]; if (dropped) void addEnglishPicture(dropped, 'coverEn'); }}>
                  {enCover ? (
                    <img src={enCover} alt="" referrerPolicy="no-referrer" />
                  ) : cover ? (
                    <button type="button" className="square-auto" onClick={() => enCoverInput.current?.click()}>
                      <img src={cover} alt="" referrerPolicy="no-referrer" />
                      <span>تُعرض النسخة العربية</span>
                    </button>
                  ) : (
                    <button type="button" className="cover-empty" onClick={() => enCoverInput.current?.click()}>
                      <strong>اختر غلافًا إنجليزيًا</strong>
                    </button>
                  )}
                </div>
                {progressRows('coverEn')}
                <div className="actions">
                  <button type="button" onClick={() => enCoverInput.current?.click()}>{enCover ? 'تغيير الغلاف الإنجليزي' : 'رفع غلاف إنجليزي'}</button>
                  {enCover ? <button className="link" type="button" onClick={() => setEnCover(null)}>إزالة الغلاف الإنجليزي</button> : null}
                </div>
                <p className="muted hint">إن تُرك فارغًا يُعرض الغلاف العربي نفسه.</p>
              </div>
              <div className="en-pic square">
                <strong>الصورة المربعة الإنجليزية</strong>
                <div className="cover-drop square-drop" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const dropped = e.dataTransfer.files?.[0]; if (dropped) void addEnglishPicture(dropped, 'squareEn'); }}>
                  {enSquare ? (
                    <img src={enSquare} alt="" referrerPolicy="no-referrer" />
                  ) : enCover ? (
                    <button type="button" className="square-auto" onClick={() => enSquareInput.current?.click()}>
                      <img src={enCover} alt="" referrerPolicy="no-referrer" />
                      <span>قصّ تلقائي من الغلاف الإنجليزي</span>
                    </button>
                  ) : (square ?? cover) ? (
                    <button type="button" className="square-auto" onClick={() => enSquareInput.current?.click()}>
                      <img src={square ?? cover ?? ''} alt="" referrerPolicy="no-referrer" />
                      <span>تُعرض النسخة العربية</span>
                    </button>
                  ) : (
                    <button type="button" className="cover-empty" onClick={() => enSquareInput.current?.click()}>
                      <strong>اختر صورة مربعة</strong>
                    </button>
                  )}
                </div>
                {progressRows('squareEn')}
                <div className="actions">
                  <button type="button" onClick={() => enSquareInput.current?.click()}>{enSquare ? 'تغيير الصورة المربعة الإنجليزية' : 'رفع صورة مربعة إنجليزية'}</button>
                  {enSquare ? <button className="link" type="button" onClick={() => setEnSquare(null)}>إزالة الصورة المربعة الإنجليزية</button> : null}
                </div>
                <p className="muted hint">إن تُركت فارغة تُعرض الصورة المربعة العربية نفسها، أو قصّ الغلاف الإنجليزي إن رفعته.</p>
              </div>
            </div>
            <input ref={enCoverInput} type="file" accept="image/*" hidden onChange={(e) => { const picked = e.target.files?.[0]; e.target.value = ''; if (picked) void addEnglishPicture(picked, 'coverEn'); }} />
            <input ref={enSquareInput} type="file" accept="image/*" hidden onChange={(e) => { const picked = e.target.files?.[0]; e.target.value = ''; if (picked) void addEnglishPicture(picked, 'squareEn'); }} />
            <div className="en-video" hidden={kind === 'popup'}>
              <strong>الفيديو الإنجليزي</strong>
              {enVideoFile ? (
                <div className="video-preview">
                  {enVideoFile.url.includes('/media/stream/') ? (
                    enVideoFile.poster ? <img src={enVideoFile.poster} alt="" /> : null
                  ) : (
                    <video src={enVideoFile.url} poster={enVideoFile.poster ?? undefined} controls playsInline preload="metadata" />
                  )}
                  <button type="button" onClick={() => setEnVideoFile(null)}>إزالة الفيديو الإنجليزي</button>
                </div>
              ) : null}
              {progressRows('videoEn')}
              <input ref={enVideoInput} type="file" accept={config.videos.types.join(',')} hidden onChange={(e) => { const picked = e.target.files?.[0]; e.target.value = ''; if (picked) void addEnglishVideo(picked); }} />
              {!enVideoFile && !pendingEnVideo ? (
                <div className="actions">
                  <button className="pick" type="button" onClick={() => enVideoInput.current?.click()}>إضافة فيديو إنجليزي</button>
                </div>
              ) : null}
              <label>
                فيديو يوتيوب بالإنجليزية (رابط)
                <input placeholder={video.trim() || 'https://youtu.be/…'} dir="ltr" value={enVideo} onChange={(e) => setEnVideo(e.target.value)} />
              </label>
              <p className="muted hint">إن تُرك فارغًا يُعرض الفيديو العربي نفسه. ويكفي فيديو إنجليزي واحد، ملفًا أو رابطًا، ليحلّ محل الفيديو العربي لقرّاء الإنجليزية.</p>
            </div>
            {enNote ? <p className="error" role="alert">{enNote}</p> : null}
          </fieldset>

          <label className="check" hidden={kind === 'popup'}>
            <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />
            تثبيت في أعلى الرسائل
          </label>

          {/* M293 (owner, 2026-11-29): the message is written now and goes out at the time he picks. */}
          {canSchedule ? (
            <fieldset>
              <legend>موعد النشر</legend>
              <div className="chips" role="group" aria-label="موعد النشر">
                <button type="button" className={later ? 'chip' : 'chip on'} aria-pressed={!later} onClick={() => setTiming('now')}>نشر الآن</button>
                <button type="button" className={later ? 'chip on' : 'chip'} aria-pressed={later} onClick={() => setTiming('later')}>جدولة</button>
              </div>
              {savedSchedule?.state === 'missed' ? <p className="error" role="alert">فات موعد هذه الرسالة دون أن تُنشر، ولم يُرسل أي إشعار. اختر موعدًا جديدًا، أو انشرها الآن.</p> : null}
              {later ? (
                <>
                  <div className="pair even">
                    <label>
                      يوم النشر
                      <input type="date" dir="ltr" value={scheduleDay} min={new Date(Date.now() + RIYADH_OFFSET_MS).toISOString().slice(0, 10)} onChange={(e) => setScheduleDay(e.target.value)} />
                    </label>
                    <label>
                      الساعة بتوقيت الرياض
                      <input type="time" dir="ltr" value={scheduleTime} onChange={(e) => setScheduleTime(e.target.value)} />
                    </label>
                  </div>
                  <label className="check">
                    <input type="checkbox" checked={schedulePush} onChange={(e) => setSchedulePush(e.target.checked)} />
                    إشعار على التطبيق عند النشر
                  </label>
                  <label className="check">
                    <input type="checkbox" checked={scheduleWhatsapp} onChange={(e) => setScheduleWhatsapp(e.target.checked)} />
                    رسالة واتساب عند النشر
                  </label>
                  <p className="muted hint">لا تظهر الرسالة في التطبيق قبل موعدها. عند الموعد تُنشر وتُرسل إشعاراتها مرة واحدة.</p>
                  {scheduleWhatsapp ? <p className="muted hint">رسائل واتساب لا تُرسل بين 10 مساءً و8 صباحًا بتوقيت الرياض.</p> : null}
                </>
              ) : null}
            </fieldset>
          ) : null}

          {error ? <p className="error" role="alert">{error}</p> : null}
          {uploading ? <p className="muted" role="status">جارٍ رفع الملفات… يتاح الحفظ بعد اكتمال الرفع.</p> : null}
          <div className="actions">
            {later ? (
              <button className="primary" type="button" disabled={busy || uploading} onClick={(event) => void save(event, 'schedule')}>
                {savedSchedule ? 'حفظ الجدولة' : 'جدولة النشر'}
              </button>
            ) : (
              <button className="primary" type="button" disabled={busy || uploading} onClick={(event) => void save(event, 'publish')}>
                {post?.status === 'published' ? 'حفظ التعديلات' : 'نشر'}
              </button>
            )}
            {post?.status === 'published' ? (
              <button type="button" disabled={busy || uploading} onClick={(event) => void save(event, 'draft')}>إلغاء النشر (مسودة)</button>
            ) : savedSchedule ? (
              <button type="button" disabled={busy || uploading} onClick={(event) => void save(event, 'unschedule')}>إلغاء الجدولة (مسودة)</button>
            ) : (
              <button type="button" disabled={busy || uploading} onClick={(event) => void save(event, 'draft')}>حفظ كمسودة</button>
            )}
          </div>
        </form>
        <PhonePreview kind={kind} title={title} body={body} cover={cover} images={images} eventDay={eventDay} place={place} options={pollOptions.map((option) => option.label)} />
      </div>
    </div>
  );
}

const KIND_LABEL: Record<PostKind, string> = { post: 'رسالة الإدارة', event: 'فعالية', poll: 'استفتاء', popup: 'بوب أب' };
const dayMonth = new Intl.DateTimeFormat('ar-u-nu-latn-ca-gregory', { day: 'numeric', month: 'long' });

/** M278: a live sketch of how the member sees the tool in the app, while it is being written. */
function PhonePreview({ kind, title, body, cover, images, eventDay, place, options }: { kind: PostKind; title: string; body: string; cover: string | null; images: string[]; eventDay: string; place: string; options: string[] }) {
  const day = kind === 'event' && /^\d{4}-\d{2}-\d{2}$/.test(eventDay) ? dayMonth.formatToParts(new Date(`${eventDay}T12:00:00`)) : null;
  const choices = options.map((label) => label.trim()).filter(Boolean);
  return (
    <aside className="phone-preview" aria-label="معاينة في التطبيق">
      <p className="muted">معاينة حيّة كما يراها العضو</p>
      <div className="phone">
        <div className="phone-cover">
          {cover ? <img src={cover} alt="" referrerPolicy="no-referrer" /> : <span className="muted">بدون غلاف</span>}
          <span className="kind-tag">{KIND_LABEL[kind]}</span>
          {day ? (
            <span className="date-chip">
              <b>{day.find((part) => part.type === 'day')?.value}</b>
              <small>{day.find((part) => part.type === 'month')?.value}</small>
            </span>
          ) : null}
        </div>
        <div className="phone-body">
          <strong dir="auto">{title.trim() || 'عنوان الأداة'}</strong>
          {kind === 'event' && place.trim() ? <span className="muted">{place.trim()}</span> : null}
          <p dir="auto">{body.trim() ? body.trim().slice(0, 160) + (body.trim().length > 160 ? '…' : '') : 'نص الرسالة يظهر هنا'}</p>
          {kind === 'poll' && choices.length > 0 ? (
            <ul className="phone-options">{choices.map((label, index) => <li key={index} dir="auto">{label}</li>)}</ul>
          ) : null}
          {images.length > 0 ? (
            <div className="phone-images">{images.slice(0, 3).map((url, index) => <img key={`${index}:${url}`} src={url} alt="" referrerPolicy="no-referrer" />)}</div>
          ) : null}
        </div>
      </div>
    </aside>
  );
}
