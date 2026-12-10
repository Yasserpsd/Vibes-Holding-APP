import { BACKUP_ADMIN_UUID_KEY } from '../backup/service.js';
import { hubCall, type HubClient } from '../hub/types.js';
import type { Notifier } from '../mail/notify.js';
import type { PushService } from '../push/service.js';
import type { KV } from '../store.js';
import type { BalanceAlert } from './service.js';

type Deps = {
  kv: KV;
  hub: HubClient;
  push: Pick<PushService, 'notify'>;
  notifier: Pick<Notifier, 'whatsappBalanceRefused'>;
  log: { info: (data: object, text: string) => void; warn: (data: object, text: string) => void };
};

/**
 * M347 (owner, 2026-12-10): how the management learns that Meta refuses the club's WhatsApp messages for an unpaid
 * balance. WhatsApp cannot carry the news (it is the channel that is down), so it travels the two roads the server
 * already has: the management e-mail (the dashboard's recipients list / NOTIFY_EMAIL, with the hub's mail as the
 * mailer's own fallback) and an app notification to every admin account. The admins are the hub's (rule 2), read with
 * the admin id the dashboard last used; when the hub refuses it, the e-mail has already left.
 * `WhatsappService` decides WHEN (once per six hours at most, the notification never at night) — this only sends.
 */
export function balanceAlertChannels(deps: Deps): { mail: (alert: BalanceAlert) => void; push: (alert: BalanceAlert) => Promise<void> } {
  return {
    mail: (alert) => deps.notifier.whatsappBalanceRefused(alert),
    push: async () => {
      try {
        const uuid = (await deps.kv.get<{ uuid: string }>(BACKUP_ADMIN_UUID_KEY))?.uuid;
        if (!uuid) {
          deps.log.warn({}, 'unpaid-balance alert: no admin id to read the admin accounts with — the e-mail alone carries it');
          return;
        }
        const admins = await hubCall(deps.hub, 'admin_accounts', { uuid, q: '', state: 'admin', page: 1, per_page: 100 });
        const ids = [...new Set(admins.items.map((account) => account.id))];
        let sent = 0;
        for (const contactId of ids) {
          // One notification per admin account, of a kind nobody can silence.
          const outcome = await deps.push.notify('system', contactId, (lang) =>
            lang === 'en'
              ? { title: 'Alert: the club’s WhatsApp messages are being refused', body: 'Meta is refusing the club’s WhatsApp messages because the account balance at Meta is unpaid, so members cannot receive their sign-in codes. Please settle the balance at Meta.', data: { type: 'system' } }
              : { title: 'تنبيه: رسائل واتساب النادي مرفوضة', body: 'ترفض Meta رسائل واتساب النادي لأن رصيد الحساب لديها غير مسدَّد، فلا تصل رموز الدخول إلى الأعضاء. يُرجى سداد الرصيد لدى Meta.', data: { type: 'system' } },
          );
          sent += outcome.sent;
        }
        deps.log.info({ admins: ids.length, sent }, 'unpaid-balance alert: admin accounts notified');
      } catch (error) {
        deps.log.warn({ err: error instanceof Error ? error.message : 'error' }, 'unpaid-balance alert: the admin accounts could not be notified');
      }
    },
  };
}
