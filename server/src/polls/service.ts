import { RequestError } from '../auth/guard.js';
import { pollClosed, type Post, type PostPoll } from '../posts/service.js';
import type { KV } from '../store.js';

/**
 * M31: votes of the «استفتاء» posts. The poll itself (question, options, closing moment) lives on
 * its post; this keeps one small document per poll — who chose what. A member votes once and his
 * choice is final (the owner's rule, 2026-09-23: «لو اخترت اختيار مينفعش اغيره»). The shares reach a
 * voter only after he voted (and only when the poll shows its results); the dashboard always sees them.
 * Owner, 2026-11-30 («يظهر بس النسبة المئوية ولكن ميظهرش كام شخص»): HOW MANY voted never leaves the
 * dashboard — a member's response carries whole percentages only, `votes` and `totalVotes` stay null.
 */
export const pollVotesKey = (postId: string) => `polls:votes:${postId}`;

type VotesDoc = { votes: Record<string, string> };

/** The poll as one viewer sees it: `percent` stays null until he may read the results; the counts are the dashboard's alone. */
export type PollView = {
  options: { id: string; label: string; votes: number | null; percent: number | null }[];
  closesAt: string | null;
  closed: boolean;
  resultsVisible: boolean;
  totalVotes: number | null;
  myVote: string | null;
};

export class PollsService {
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly kv: KV) {}

  private async load(postId: string): Promise<Record<string, string>> {
    return (await this.kv.get<VotesDoc>(pollVotesKey(postId)))?.votes ?? {};
  }

  /** One member, one final vote: a second attempt is refused, whatever it picks. */
  async vote(post: Post, contactId: number, optionId: string, now = Date.now()): Promise<void> {
    const poll = post.poll;
    if (post.kind !== 'poll' || !poll) throw new RequestError('not_poll', 'هذا المنشور ليس استفتاء', 400);
    if (pollClosed(poll, now)) throw new RequestError('poll_closed', 'انتهى هذا الاستفتاء ولم يعد التصويت متاحًا', 409);
    if (!poll.options.some((option) => option.id === optionId)) throw new RequestError('bad_option', 'هذا الخيار غير موجود في الاستفتاء', 400);
    const run = this.chain.then(async () => {
      const votes = await this.load(post.id);
      if (votes[String(contactId)] !== undefined) throw new RequestError('already_voted', 'سبق أن سجّلت صوتك في هذا الاستفتاء ولا يمكن تغييره', 409);
      votes[String(contactId)] = optionId;
      await this.kv.set(pollVotesKey(post.id), { votes });
    });
    this.chain = run.catch(() => undefined);
    await run;
  }

  /** M269: the accounts that already voted — a reminder of the poll leaves them alone. */
  async voters(postId: string): Promise<number[]> {
    return Object.keys(await this.load(postId)).map(Number).filter((id) => Number.isInteger(id) && id > 0);
  }

  /** M274: who chose what, by account — the dashboard's follow-up list names every voter's choice (admins only). */
  async ballots(postId: string): Promise<Map<number, string>> {
    const out = new Map<number, string>();
    for (const [contactId, optionId] of Object.entries(await this.load(postId))) {
      const id = Number(contactId);
      if (Number.isInteger(id) && id > 0) out.set(id, optionId);
    }
    return out;
  }

  /** Counts per option (removed options' votes count nowhere) and the total of counted voters. */
  async results(postId: string, poll: PostPoll): Promise<{ counts: Record<string, number>; total: number }> {
    const votes = await this.load(postId);
    const counts = Object.fromEntries(poll.options.map((option) => [option.id, 0]));
    let total = 0;
    for (const optionId of Object.values(votes)) {
      if (counts[optionId] !== undefined) {
        counts[optionId] += 1;
        total += 1;
      }
    }
    return { counts, total };
  }

  /** Whole percentages that add up to 100 (largest remainder); all zero while nobody voted. */
  static shares(counts: number[]): number[] {
    const total = counts.reduce((sum, count) => sum + count, 0);
    if (total <= 0) return counts.map(() => 0);
    const exact = counts.map((count) => (count * 100) / total);
    const shares = exact.map(Math.floor);
    const order = exact.map((value, index) => ({ index, rest: value - Math.floor(value) })).sort((a, b) => b.rest - a.rest || a.index - b.index);
    for (let left = 100 - shares.reduce((sum, share) => sum + share, 0), at = 0; left > 0; left -= 1, at += 1) shares[order[at % order.length]!.index]! += 1;
    return shares;
  }

  /**
   * The poll block a response carries. A voter reads the shares after his vote when the poll shows
   * its results, everyone reads them once it closed (still only when it shows them); the dashboard
   * (`admin`) always reads them.
   */
  async view(post: Post, contactId: number | null, admin = false, now = Date.now()): Promise<PollView | null> {
    const poll = post.poll;
    if (post.kind !== 'poll' || !poll) return null;
    const closed = pollClosed(poll, now);
    const myVote = contactId === null ? null : ((await this.load(post.id))[String(contactId)] ?? null);
    const open = admin || (poll.resultsVisible && (myVote !== null || closed));
    const { counts, total } = open ? await this.results(post.id, poll) : { counts: {} as Record<string, number>, total: 0 };
    const shares = PollsService.shares(poll.options.map((option) => counts[option.id] ?? 0));
    return {
      // The counts are for the dashboard only; everyone else reads the share and nothing that tells how many voted.
      options: poll.options.map((option, index) => ({ id: option.id, label: option.label, votes: admin ? (counts[option.id] ?? 0) : null, percent: open ? (shares[index] ?? 0) : null })),
      closesAt: poll.closesAt,
      closed,
      resultsVisible: poll.resultsVisible,
      totalVotes: admin ? total : null,
      myVote,
    };
  }

  /** A deleted poll takes its votes with it. */
  async remove(postId: string): Promise<void> {
    const run = this.chain.then(() => this.kv.delete(pollVotesKey(postId)));
    this.chain = run.catch(() => undefined);
    await run;
  }
}
