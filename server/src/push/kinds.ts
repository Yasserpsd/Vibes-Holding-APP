/**
 * M297 «إعدادات الإشعارات»: every app notification belongs to ONE kind. The member switches whole kinds on or off
 * from the app (push/prefs.ts keeps his choice, per account); the push service holds a silenced kind for his
 * devices in one place (`PushService.deliverItems`), so no sender has to remember the choice.
 *
 * A sender says its kind on the message (`PushMessage.kind`, or `PushService.notify(kind, …)` for one account).
 * A sender that says nothing is read from its `data.type` below — every sender that existed before M297 is
 * covered this way. A kind nobody knows is SENT to everyone and logged: a notification is never lost to a typo.
 */

/** The kinds a member may silence, in the order the app lists them. */
export const SWITCHABLE_KINDS = ['management', 'events', 'workshops', 'projects', 'membership', 'introductions', 'advisor'] as const;
export type SwitchableKind = (typeof SWITCHABLE_KINDS)[number];

/**
 * Never silenced, whatever the member chose: his own money, bookings and requests, the answers he is waiting
 * for, and what happens to his own account.
 *  - payment: a payment's result            - booking: a ticket, an HQ booking, the reminder of his own event
 *  - seat_offer: a waiting-list seat (M294) - request: the status of something he asked for
 *  - reply: a person answered him           - account: his membership was activated, granted or taken back
 *  - system: the dashboard's test message
 */
export const FIXED_KINDS = ['payment', 'booking', 'seat_offer', 'request', 'reply', 'account', 'system'] as const;
export type FixedKind = (typeof FIXED_KINDS)[number];

export type PushKind = SwitchableKind | FixedKind;

/**
 * What each switchable kind covers today (the app's own wording lives in its strings, `notifications.kind.*`):
 *  - management: a management message (posts, polls, their reminders)
 *  - events: «نبّه الأعضاء» for an agenda event or a meetup
 *  - workshops: the daily nudge for the coming workshops; new recordings
 *  - projects: the Projects Bank pick of 12:00, every 3 days (M333); alerts for a followed project (M298)
 *  - membership: reminders about his membership — renewal, unused hours (M299)
 *  - introductions: another member asked to be introduced to him (M295)
 *  - advisor: the advisor's daily message, the market alerts and the marketer's daily reminder. This is the
 *    M87b mute, the same stored choice (`companion:muted`), shown as one more switch.
 */
const TYPE_KINDS: Record<string, PushKind> = {
  post: 'management',
  agenda: 'events',
  project: 'projects',
  companion: 'advisor',
  'market-alert': 'advisor',
  'affiliate-reminder': 'advisor',
  payment: 'payment',
  hq_visit: 'booking',
  request: 'request',
  profile: 'request',
  persona: 'request',
  affiliate: 'request',
  advisor: 'reply',
  contact: 'reply',
  membership: 'account',
  test: 'system',
  // M326: a message to a visitor's device (no account, so nobody's choice to read) — push/visitors.ts.
  visitor: 'system',
  // Senders built beside M297 (2026-11-30), named here so they are right even before they state a kind:
  hq_waitlist: 'seat_offer',
  renewal: 'membership',
};

const SWITCHABLE = new Set<string>(SWITCHABLE_KINDS);
const FIXED = new Set<string>(FIXED_KINDS);

export function isSwitchableKind(value: unknown): value is SwitchableKind {
  return typeof value === 'string' && SWITCHABLE.has(value);
}

export type KindReading =
  /** A kind the member may silence. */
  | { kind: SwitchableKind; switchable: true; known: true }
  /** A kind that always goes out. */
  | { kind: FixedKind; switchable: false; known: true }
  /** Nothing this file knows: sent to everyone, and logged by the push service. `label` is what the sender said. */
  | { kind: null; switchable: false; known: false; label: string };

/** The kind of one message: what the sender said, else what its `data.type` means. */
export function readKind(message: { kind?: string; data?: Record<string, string> }): KindReading {
  const said = typeof message.kind === 'string' && message.kind ? message.kind : null;
  const type = message.data?.type;
  const kind = said ?? (type ? TYPE_KINDS[type] : undefined);
  if (kind && SWITCHABLE.has(kind)) return { kind: kind as SwitchableKind, switchable: true, known: true };
  if (kind && FIXED.has(kind)) return { kind: kind as FixedKind, switchable: false, known: true };
  return { kind: null, switchable: false, known: false, label: said ? `kind:${said}` : `type:${type ?? 'none'}` };
}
