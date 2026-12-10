import type { ReactNode } from 'react';

import type { PostAudience, PostChannels, ReachSkip } from '../api';
import { formatNumber } from '../format';
import '../reach.css';

/**
 * M342 (owner, 2026-12-08: «يكون في تحديد فعلي للرقم الحقيقي اللي هرسله… يظهرلي ايه السبب اللي مش بيخلي ناس كتير
 * تستلم»): the words of every reason an account is left out of a channel. The server sends the reason's name
 * (whatsapp/audience.ts, whatsapp/reasons.ts); a code of Meta's, or an English error, never reaches the screen.
 */
const WHATSAPP_SKIP: Record<string, string> = {
  opened: 'فتحوا الرسالة فلا يحتاجون تذكيرًا',
  no_phone: 'بدون رقم جوال',
  bad_phone: 'رقم لا يصلح للواتساب',
  not_on_whatsapp: 'بلا واتساب: أجاب واتساب أن الرقم ليس عليه، فلا يُعاد الإرسال إليه قبل 30 يومًا',
  told_today: 'وصلهم إشعار من الإدارة على واتساب اليوم',
  same_phone: 'رقمهم مسجّل على حساب آخر في الإرسال نفسه',
  over_cap: 'فوق حد الإرسال الواحد على واتساب',
  reminded_week: 'وصلهم تذكير خلال آخر 7 أيام',
  unreachable: 'بلا رقم يصله واتساب',
  gone: 'حساب لم يعد موجودًا',
};
const PUSH_SKIP: Record<string, string> = {
  opened: 'فتحوا الرسالة فلا يحتاجون تذكيرًا',
  silenced: 'أوقفوا إشعارات رسائل الإدارة من إعداداتهم',
  no_device: 'بدون جهاز مسجّل للإشعارات',
};
const OTHER = 'أسباب أخرى';

/** After a send: why WhatsApp did not deliver to a number, or was never asked to. */
export const REFUSAL_TEXT: Record<string, string> = {
  marketing_hold: 'حجبها واتساب عن هذا الرقم (حد Meta للرسائل الترويجية لكل شخص)',
  stopped_marketing: 'العضو أوقف استقبال الرسائل الترويجية من حساب النادي على واتساب',
  meta_experiment: 'لم تسلّمها Meta لهذا الرقم (تجربة تجريها Meta على بعض الأرقام)',
  not_on_whatsapp: 'الرقم ليس على واتساب أو لا يستقبل الرسائل',
  unpaid_balance: 'رصيد حساب واتساب عند Meta غير مدفوع',
  template: 'قالب الرسالة موقوف أو غير معتمد عند Meta',
  rate_limit: 'تجاوز حد الإرسال عند واتساب',
  restricted: 'حساب واتساب مقيّد عند Meta',
  meta_down: 'عطل مؤقت عند واتساب',
  no_phone: 'بدون رقم جوال، فلم تُرسل إليه رسالة واتساب',
  bad_phone: 'رقمه لا يصلح للواتساب، فلم تُرسل إليه',
  same_phone: 'رقمه مسجّل على حساب آخر أُرسلت إليه الرسالة',
  other: OTHER,
};
export const refusalText = (reason: string | null | undefined): string => REFUSAL_TEXT[reason ?? 'other'] ?? OTHER;

const HOLD_TEXT: Record<string, string> = {
  unpaid_balance: 'رصيد حساب واتساب عند Meta غير مدفوع: آخر رسالة رُفضت لهذا السبب، وتُرفض كل الرسائل حتى يُسدَّد.',
  restricted: 'حساب واتساب مقيّد عند Meta: آخر رسالة رُفضت لهذا السبب.',
};

function Skips({ lead, skipped, words }: { lead: string; skipped: ReachSkip[]; words: Record<string, string> }) {
  const total = skipped.reduce((sum, entry) => sum + entry.count, 0);
  if (total === 0) return null;
  return (
    <div className="reach-skips">
      <p className="reach-lead">
        <span>{lead}</span>
        <b className="num">{formatNumber(total)}</b>
      </p>
      <ul>
        {skipped.map((entry) => (
          <li key={entry.reason}>
            <span>{words[entry.reason] ?? OTHER}</span>
            <b className="num">{formatNumber(entry.count)}</b>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Channel({ icon, name, count, unit, children }: { icon: string; name: string; count: number | null; unit: string; children?: ReactNode }) {
  return (
    <section className="reach-channel">
      <header>
        <span className="reach-name"><span aria-hidden="true">{icon}</span> <span>{name}</span></span>
        <b className="num reach-count">{count === null ? '—' : formatNumber(count)}</b>
        <span className="reach-unit">{unit}</span>
      </header>
      {children}
    </section>
  );
}

/**
 * The four channels of a management message, each with the number it really reaches now and the reason for every
 * account it leaves out. `remind` = the figures of «إرسال تذكير» (whoever opened the message is left alone).
 */
export function ChannelReach({ channels, remind = false }: { channels: PostChannels; remind?: boolean }) {
  const { inbox, whatsapp, push, email } = channels;
  const off = whatsapp.state === 'off';
  const night = whatsapp.state === 'night';
  // M347: a new message at night — it shows in the app now, its WhatsApp notice leaves at 08:00 Riyadh.
  const morning = whatsapp.state === 'morning';
  return (
    <div className="reach-channels">
      <Channel icon="📥" name="داخل التطبيق" count={inbox.reach} unit={remind ? 'حسابًا الرسالة في بريد الوارد عندهم' : 'حسابًا تظهر لهم الرسالة في بريد الوارد'}>
        {remind && inbox.opened !== null ? (
          <p className="reach-line">
            <span>فتحوا الرسالة حتى الآن</span>
            <b className="num">{formatNumber(inbox.opened)}</b>
          </p>
        ) : null}
        {inbox.reach === null ? <p className="reach-warn">تعذّر قراءة سجل الأعضاء الآن. أعد المحاولة بعد قليل.</p> : null}
      </Channel>
      <Channel icon="💬" name="واتساب" count={off || night ? 0 : whatsapp.send} unit={off || night ? 'رسالة تُرسل الآن' : morning ? 'رقمًا تُرسل إليه الرسالة 8:00 ص' : 'رقمًا تُرسل إليه الرسالة الآن'}>
        {off ? <p className="reach-warn">واتساب غير مفعّل على هذا الخادم: لا تُرسل رسائل واتساب.</p> : null}
        {night ? <p className="reach-warn">الوقت الآن بين 10 مساءً و8 صباحًا بتوقيت الرياض: لا يُرسل واتساب ليلًا.</p> : null}
        {morning ? <p className="reach-warn">الوقت الآن بين 10 مساءً و8 صباحًا بتوقيت الرياض: تظهر الرسالة في التطبيق ويصل إشعارها الآن، وتُرسل رسالة واتساب 8:00 ص.</p> : null}
        {night && whatsapp.send !== null ? (
          <p className="reach-line">
            <span>تُرسل إليهم لو أُعيد التذكير نهارًا</span>
            <b className="num">{formatNumber(whatsapp.send)}</b>
          </p>
        ) : null}
        {whatsapp.hold ? <p className="reach-warn">{HOLD_TEXT[whatsapp.hold] ?? HOLD_TEXT.restricted}</p> : null}
        {!off && whatsapp.doubtful > 0 ? (
          <p className="reach-line">
            <span>منها أرقام أجاب واتساب في آخر مرة أنها ليست عليه، والأرجح ألا تصلها</span>
            <b className="num">{formatNumber(whatsapp.doubtful)}</b>
          </p>
        ) : null}
        {off ? null : <Skips lead="لا تُرسل إلى" skipped={whatsapp.skipped} words={WHATSAPP_SKIP} />}
      </Channel>
      <Channel icon="🔔" name="إشعار التطبيق" count={push.accounts} unit="حسابًا يصلهم الإشعار على أجهزتهم">
        <p className="reach-line">
          <span>الأجهزة التي يصلها الإشعار</span>
          <b className="num">{formatNumber(push.devices)}</b>
        </p>
        <Skips lead="لا يصل إلى" skipped={push.skipped} words={PUSH_SKIP} />
      </Channel>
      {email && !off ? (
        <Channel icon="✉️" name="البريد الإلكتروني" count={email.fallback} unit="منهم لديهم بريد">
          <p className="reach-note">بديل عن واتساب فقط: إذا حجب واتساب الرسالة عن رقم بعد 3 محاولات، تُرسل إلى بريد صاحبه.</p>
          {email.none > 0 ? (
            <p className="reach-line">
              <span>بلا بريد إلكتروني</span>
              <b className="num">{formatNumber(email.none)}</b>
            </p>
          ) : null}
        </Channel>
      ) : null}
    </div>
  );
}

/**
 * A new message that starts from the members page: the selection's audience waits here until «رسائل الإدارة» opens
 * its editor with it. Read at mount and cleared after it, so a reload or a later visit starts plain.
 */
let waiting: PostAudience | null = null;
export function composeFor(audience: PostAudience): void {
  waiting = audience;
  window.location.hash = '#posts';
}
export const composeWaiting = (): PostAudience | null => waiting;
export function composeTaken(): void {
  waiting = null;
}
