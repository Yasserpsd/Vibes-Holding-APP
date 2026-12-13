import { RequestError } from '../auth/guard.js';
import { riyadhDay } from '../riyadh.js';
import type { KV } from '../store.js';

/**
 * M107 «أكواد الخصم»: the owner creates codes from the dashboard (percent, usage cap, validity
 * window) and hands them out. A code is applied inside the unified booking/payment flow; a 100%
 * code confirms without the gateway — that is how «بدون رسوم» attendance works now (owner,
 * 2026-10-20: every activity has a price; whoever should attend without paying gets a 100% code).
 * A use is recorded only when the booking is confirmed (paid, or free by the code).
 * M359 (owner, 2026-12-12: «امنعها عن الأعضاء», told that the 100% attendance codes are among them): every code is
 * for NON-members — an account with an active annual membership pays its member price and no code is accepted from
 * it, the month's automatic one, a hand-made one and a 100% one alike (`check` with `member`).
 */
export const DISCOUNT_CODES_KEY = 'discounts:codes';
export const DISCOUNT_USES_KEY = 'discounts:uses';
export const DISCOUNT_MONTHLY_KEY = 'discounts:monthly';
const MAX_USES_KEPT = 20_000;
const CODE_PATTERN = /^[A-Z0-9][A-Z0-9-]{2,29}$/;

export type DiscountCode = {
  code: string;
  percent: number;
  maxUses: number;
  /** Riyadh days `2026-10-20`; empty = open on that side. */
  startsAt: string;
  endsAt: string;
  enabled: boolean;
  note: string;
  createdAt: string;
  updatedAt: string;
};

export type DiscountCodeInput = Pick<DiscountCode, 'code' | 'percent' | 'maxUses' | 'startsAt' | 'endsAt' | 'enabled' | 'note'>;

export type DiscountUse = {
  code: string;
  contactId: number;
  name: string;
  /** What the code paid for: a service key, or `agenda:<eventId>`. */
  context: string;
  label: string;
  amountBefore: number;
  amountAfter: number;
  paymentId: string | null;
  at: string;
};

export type AdminDiscountCode = DiscountCode & { used: number };

/**
 * M176 (owner, 2026-11-01): one automatic code that is always active and renames itself every
 * Riyadh month — NOVDEAL in November, DECDEAL in December. Priced screens show it already applied,
 * so the member feels the saving without typing anything. The owner sets the percent (or turns it
 * off) from the dashboard; it has no usage cap and lives only inside its month.
 * M359 (owner, 2026-12-12): like every code it is for NON-members only — see `activeMonthlyFor` and `codeFor`.
 */
export type MonthlyDiscountSettings = { enabled: boolean; percent: number; suffix: string };
export const MONTHLY_DEFAULTS: MonthlyDiscountSettings = { enabled: true, percent: 10, suffix: 'DEAL' };
/** M359: what an annual member reads when any code is tried on his member price. */
export const MEMBERS_NO_CODES_TEXT = 'أكواد الخصم خاصة بغير الأعضاء، وعضويتك السنوية تمنحك سعر الأعضاء مباشرة.';
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

/** The Riyadh month's code (`NOVDEAL`) and its last day. */
export function monthlyCode(suffix: string, now = Date.now()): { code: string; endsAt: string } {
  const [year, month] = riyadhDay(now).split('-').map(Number) as [number, number];
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const mm = String(month).padStart(2, '0');
  return { code: `${MONTHS[month - 1]}${suffix}`, endsAt: `${year}-${mm}-${String(lastDay).padStart(2, '0')}` };
}

export type ActiveMonthlyDiscount = { code: string; percent: number; endsAt: string };

/** What a validated code means for one amount. */
export type AppliedDiscount = { code: string; percent: number; amountBefore: number; amountAfter: number };

export function discountedAmount(amount: number, percent: number): number {
  return Math.max(0, Math.round((amount * (100 - percent)) / 100));
}

export function normalizeCode(raw: string): string {
  return raw.trim().toUpperCase();
}

type Deps = { kv: KV };

export class DiscountsService {
  private codesChain: Promise<unknown> = Promise.resolve();
  private usesChain: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: Deps) {}

  private async loadCodes(): Promise<DiscountCode[]> {
    return (await this.deps.kv.get<{ codes: DiscountCode[] }>(DISCOUNT_CODES_KEY))?.codes ?? [];
  }

  private mutateCodes<T>(change: (codes: DiscountCode[]) => T): Promise<T> {
    const run = this.codesChain.then(async () => {
      const codes = await this.loadCodes();
      const result = change(codes);
      await this.deps.kv.set(DISCOUNT_CODES_KEY, { codes });
      return result;
    });
    this.codesChain = run.catch(() => undefined);
    return run;
  }

  private async loadUses(): Promise<DiscountUse[]> {
    return (await this.deps.kv.get<{ uses: DiscountUse[] }>(DISCOUNT_USES_KEY))?.uses ?? [];
  }

  private mutateUses<T>(change: (uses: DiscountUse[]) => T): Promise<T> {
    const run = this.usesChain.then(async () => {
      const uses = await this.loadUses();
      const result = change(uses);
      await this.deps.kv.set(DISCOUNT_USES_KEY, { uses: uses.slice(-MAX_USES_KEPT) });
      return result;
    });
    this.usesChain = run.catch(() => undefined);
    return run;
  }

  private static validate(input: DiscountCodeInput): DiscountCodeInput {
    const code = normalizeCode(input.code);
    if (!CODE_PATTERN.test(code)) throw new RequestError('invalid', 'الكود من 3 إلى 30 حرفًا لاتينيًا أو رقمًا');
    if (!Number.isInteger(input.percent) || input.percent < 1 || input.percent > 100) throw new RequestError('invalid', 'نسبة الخصم من 1 إلى 100');
    if (!Number.isInteger(input.maxUses) || input.maxUses < 1) throw new RequestError('invalid', 'حدد عدد مرات الاستخدام');
    return { ...input, code, note: input.note.trim().slice(0, 200) };
  }

  async create(input: DiscountCodeInput, now = Date.now()): Promise<DiscountCode> {
    const clean = DiscountsService.validate(input);
    const stamp = new Date(now).toISOString();
    return this.mutateCodes((codes) => {
      if (codes.some((entry) => entry.code === clean.code)) throw new RequestError('duplicate', 'هذا الكود موجود بالفعل');
      const row: DiscountCode = { ...clean, createdAt: stamp, updatedAt: stamp };
      codes.push(row);
      return row;
    });
  }

  async update(code: string, patch: Partial<DiscountCodeInput>, now = Date.now()): Promise<DiscountCode> {
    const key = normalizeCode(code);
    return this.mutateCodes((codes) => {
      const row = codes.find((entry) => entry.code === key);
      if (!row) throw new RequestError('not_found', 'الكود غير موجود', 404);
      const next = DiscountsService.validate({ ...row, ...patch, code: row.code });
      Object.assign(row, next, { updatedAt: new Date(now).toISOString() });
      return row;
    });
  }

  async remove(code: string): Promise<boolean> {
    const key = normalizeCode(code);
    return this.mutateCodes((codes) => {
      const index = codes.findIndex((entry) => entry.code === key);
      if (index < 0) return false;
      codes.splice(index, 1);
      return true;
    });
  }

  async usesOf(code: string): Promise<DiscountUse[]> {
    const key = normalizeCode(code);
    return (await this.loadUses()).filter((entry) => entry.code === key).sort((a, b) => b.at.localeCompare(a.at));
  }

  async adminList(): Promise<AdminDiscountCode[]> {
    const [codes, uses] = await Promise.all([this.loadCodes(), this.loadUses()]);
    const counts = new Map<string, number>();
    for (const use of uses) counts.set(use.code, (counts.get(use.code) ?? 0) + 1);
    return codes
      .map((row) => ({ ...row, used: counts.get(row.code) ?? 0 }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async monthlySettings(): Promise<MonthlyDiscountSettings> {
    return { ...MONTHLY_DEFAULTS, ...(await this.deps.kv.get<Partial<MonthlyDiscountSettings>>(DISCOUNT_MONTHLY_KEY)) };
  }

  async setMonthlySettings(patch: Partial<MonthlyDiscountSettings>): Promise<MonthlyDiscountSettings> {
    const next = { ...(await this.monthlySettings()), ...patch };
    if (!Number.isInteger(next.percent) || next.percent < 1 || next.percent > 90) throw new RequestError('invalid', 'نسبة الخصم الشهري من 1 إلى 90');
    next.suffix = normalizeCode(next.suffix);
    if (!/^[A-Z]{2,12}$/.test(next.suffix)) throw new RequestError('invalid', 'نهاية الكود من 2 إلى 12 حرفًا لاتينيًا');
    await this.deps.kv.set(DISCOUNT_MONTHLY_KEY, next);
    return next;
  }

  /** This month's automatic code, or null when the owner turned it off. */
  async activeMonthly(now = Date.now()): Promise<ActiveMonthlyDiscount | null> {
    const settings = await this.monthlySettings();
    if (!settings.enabled) return null;
    return { ...monthlyCode(settings.suffix, now), percent: settings.percent };
  }

  /**
   * M359 (owner, 2026-12-12: «ألغي أي خصم تاني للأعضاء… خليه فقط خاص بغير الأعضاء»): the monthly deal belongs to
   * non-members only — an annual member already pays the member price and nothing stacks on it. What the priced
   * screens of THIS viewer show: null for a member, so every app build stops drawing the badge for him.
   */
  async activeMonthlyFor(member: boolean, now = Date.now()): Promise<ActiveMonthlyDiscount | null> {
    return member ? null : this.activeMonthly(now);
  }

  /** Whether this text is the month's automatic code (never a code the owner made by hand). */
  async isMonthly(raw: string, now = Date.now()): Promise<boolean> {
    const monthly = await this.activeMonthly(now);
    return Boolean(monthly && monthly.code === normalizeCode(raw));
  }

  /**
   * M359: the code a payment goes on with for this viewer. An app bundle that still sends the month's code for a
   * member (a build older than the rule, or one whose screen was opened before the membership) pays the member price
   * with no error: that code is simply left out, because the member never typed it. Any other code stays in hand and
   * `apply` refuses it for a member with the sentence he reads.
   */
  async codeFor(raw: string | undefined, member: boolean, now = Date.now()): Promise<string | undefined> {
    if (!raw || !raw.trim()) return undefined;
    return member && (await this.isMonthly(raw, now)) ? undefined : raw;
  }

  /** The code when it is usable right now; a clear Arabic error otherwise. `member` = the viewer holds an active annual membership (M359). */
  async check(raw: string, now = Date.now(), member = false): Promise<DiscountCode> {
    const key = normalizeCode(raw);
    if (!key) throw new RequestError('invalid', 'اكتب كود الخصم');
    // M359: no code is accepted from an annual member — his member price is the only reduction.
    if (member) throw new RequestError('members_excluded', MEMBERS_NO_CODES_TEXT, 409);
    const monthly = await this.activeMonthly(now);
    if (monthly && monthly.code === key) {
      const stamp = new Date(now).toISOString();
      return { code: key, percent: monthly.percent, maxUses: Number.MAX_SAFE_INTEGER, startsAt: '', endsAt: monthly.endsAt, enabled: true, note: 'monthly', createdAt: stamp, updatedAt: stamp };
    }
    const row = (await this.loadCodes()).find((entry) => entry.code === key);
    if (!row || !row.enabled) throw new RequestError('not_found', 'كود الخصم غير صحيح', 404);
    const today = riyadhDay(now);
    if (row.startsAt && today < row.startsAt) throw new RequestError('not_started', 'هذا الكود لم يبدأ بعد');
    if (row.endsAt && today > row.endsAt) throw new RequestError('expired', 'انتهت صلاحية هذا الكود');
    const used = (await this.loadUses()).filter((entry) => entry.code === key).length;
    if (used >= row.maxUses) throw new RequestError('exhausted', 'استُنفدت مرات استخدام هذا الكود');
    return row;
  }

  /** Validates the code against an amount; what the member sees before paying. */
  async apply(raw: string, amount: number, now = Date.now(), member = false): Promise<AppliedDiscount> {
    const row = await this.check(raw, now, member);
    return { code: row.code, percent: row.percent, amountBefore: amount, amountAfter: discountedAmount(amount, row.percent) };
  }

  /** Records one confirmed use (the booking was paid, or confirmed free by a 100% code). */
  async recordUse(use: Omit<DiscountUse, 'at'>, now = Date.now()): Promise<void> {
    await this.mutateUses((uses) => {
      // A payment settles exactly once, but the webhook may repeat: the same payment never counts twice.
      if (use.paymentId && uses.some((entry) => entry.paymentId === use.paymentId)) return;
      uses.push({ ...use, at: new Date(now).toISOString() });
    });
  }
}
