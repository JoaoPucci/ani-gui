// The notices a tracker write puts on the toast stack, held to a
// reference model over sampled interleavings of writes starting, held
// back by a rate limit, dropping, giving up after every try dropped,
// landing and being refused, and of the viewer closing any notice on
// the stack, for one show on two trackers, and two accounts.
//
// The steps drive `writeNotice` and `takeDownNotice` the way
// `saveWhenTrackerAllows` (`busy-save.ts`) does for a progress write: a
// write's start takes the show's notice down; a rate limit's wait puts
// up a busy notice; a drop says the write is being tried again only
// while no newer write of the show has taken it over; once every try
// dropped, a write still its show's newest says it could not be saved,
// and one taken over ends saying nothing; and a write that ends, landed
// or not, lets go of its notice. The steps also hold back a write a
// newer one has taken over. `busy-save.ts` should put up no notice for
// one (`busy-save-superseded.test.ts`), but the notice rules still say
// what one does, and it is the one way a notice of a write still under
// way is taken down by another write rather than closed by the viewer.
//
// The model is the rule as `write-notices.ts`, `unsaved-notices.ts`
// and `busy-notice.ts` state it. Each show has at most two notices up:
// the one its writes keep, busy or being tried again, which each one
// put up replaces; and the one saying a write could not be saved. A
// drop puts the notice that the write is being tried again up at the
// first drop, and again at a later one when another notice took its
// place, and is quiet while it stands; once the viewer has closed it,
// the write keeps quiet for the rest of its life, and a busy notice of
// its own put up meanwhile goes at its next drop. A write that could not
// be saved says so in that notice where it stands and is still the
// show's, or else in the show's older notice saying so, or else in a
// new one; one such notice per show. No write's start takes that
// notice down: the viewer closes it, or a newer write for the same
// account lands whose episode is not lower. After every step the toast
// stack, in order, is what the model says.

import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';

import type * as WriteNotices from './write-notices';
import type * as Toasts from '$lib/toasts/store.svelte';

// The steps put up their own words: the messages, which the notices
// import for words of their own, are not read, and loading them again
// for every run would cost most of the run.
vi.mock('$lib/paraglide/messages', () => ({ m: {} }));

/** The trackers and shows the writes are for: one show, on two
 *  trackers, whose notices stand apart and side by side. */
const KEYS = ['anilist:1', 'mal:1'] as const;
const USERS = ['user-1', 'user-2'] as const;

type Kind = 'info' | 'warning' | 'error';

/** A notice on the model's stack. */
interface Shown {
	tag: number;
	kind: Kind;
	text: string;
}

/** One write, as the model follows it. */
interface Write {
	n: number;
	key: string;
	user: string;
	episode: number;
	/** A newer write of the show took its episode over. */
	takenOver: boolean;
	ended: boolean;
	drops: number;
	/** The viewer closed its notice that it was being tried again. */
	closed: boolean;
}

interface Model {
	writes: Write[];
	stack: Shown[];
	/** Per show, the notice its writes keep: whose, and which. */
	kept: Map<string, { tag: number; by: number; busy: boolean }>;
	/** Per show, the notice saying a write could not be saved, and that
	 *  write. */
	unsaved: Map<string, { tag: number; by: number }>;
	tags: number;
}

interface Real {
	notices: WriteNotices.WriteNotice[];
	writeNotices: typeof WriteNotices;
	toasts: typeof Toasts.toastStore;
}

const busyText = (n: number) => `busy ${n}`;
const retryingText = (n: number) => `retrying ${n}`;
const unsavedText = (n: number) => `not saved ${n}`;

function show(m: Model, kind: Kind, text: string): number {
	const tag = ++m.tags;
	m.stack.push({ tag, kind, text });
	return tag;
}

function remove(m: Model, tag: number): void {
	m.stack = m.stack.filter((s) => s.tag !== tag);
}

/** The show's kept notice goes, whoever put it up. */
function takeDownKept(m: Model, key: string): void {
	const kept = m.kept.get(key);
	if (kept) remove(m, kept.tag);
	m.kept.delete(key);
}

/** The write ends: its kept notice goes with it, if it is still the
 *  show's. */
function release(m: Model, w: Write): void {
	if (m.kept.get(w.key)?.by === w.n) takeDownKept(m, w.key);
	w.ended = true;
}

const model = {
	start(m: Model, key: string, episode: number, user: string): void {
		takeDownKept(m, key);
		for (const w of m.writes) if (w.key === key && !w.ended) w.takenOver = true;
		m.writes.push({
			n: m.writes.length,
			key,
			user,
			episode,
			takenOver: false,
			ended: false,
			drops: 0,
			closed: false
		});
	},
	busy(m: Model, w: Write): void {
		takeDownKept(m, w.key);
		m.kept.set(w.key, { tag: show(m, 'info', busyText(w.n)), by: w.n, busy: true });
	},
	drop(m: Model, w: Write): void {
		w.drops += 1;
		if (w.takenOver) return;
		const kept = m.kept.get(w.key);
		if (w.closed) {
			if (kept?.by === w.n) takeDownKept(m, w.key);
			return;
		}
		if (kept?.by === w.n && !kept.busy) return;
		takeDownKept(m, w.key);
		m.kept.set(w.key, { tag: show(m, 'warning', retryingText(w.n)), by: w.n, busy: false });
	},
	giveUp(m: Model, w: Write): void {
		if (!w.takenOver) {
			const kept = m.kept.get(w.key);
			const older = m.unsaved.get(w.key);
			const text = unsavedText(w.n);
			let tag: number;
			if (kept?.by === w.n && !kept.busy) {
				tag = kept.tag;
				m.kept.delete(w.key);
				if (older) remove(m, older.tag);
			} else if (older) {
				tag = older.tag;
			} else {
				tag = show(m, 'error', text);
			}
			const shown = m.stack.find((s) => s.tag === tag)!;
			shown.kind = 'error';
			shown.text = text;
			m.unsaved.set(w.key, { tag, by: w.n });
		}
		release(m, w);
	},
	land(m: Model, w: Write): void {
		const failed = m.unsaved.get(w.key);
		if (failed) {
			const f = m.writes[failed.by];
			if (f.n < w.n && f.user === w.user && w.episode >= f.episode) {
				remove(m, failed.tag);
				m.unsaved.delete(w.key);
			}
		}
		release(m, w);
	},
	close(m: Model, tag: number): void {
		remove(m, tag);
		for (const [key, kept] of m.kept) {
			if (kept.tag !== tag) continue;
			if (!kept.busy) m.writes[kept.by].closed = true;
			m.kept.delete(key);
		}
		for (const [key, failed] of m.unsaved) if (failed.tag === tag) m.unsaved.delete(key);
	}
};

/** The writes not yet ended. */
const open = (m: Model) => m.writes.filter((w) => !w.ended);

function compare(m: Model, real: Real, did: string): void {
	const seen = real.toasts.items.map(
		(t) => `${t.kind}: ${t.message}${t.duration === null ? '' : ' (passing)'}`
	);
	const want = m.stack.map((s) => `${s.kind}: ${s.text}`);
	expect(seen, `after ${did}`).toEqual(want);
	// Never more than one notice per show saying a write could not be
	// saved, nor more than one its writes keep.
	for (const key of KEYS) {
		const of = (kind: Kind) =>
			real.toasts.items.filter((t) => {
				const n = Number(t.message.split(' ').at(-1));
				return t.kind === kind && m.writes[n]?.key === key;
			}).length;
		expect(of('error'), `after ${did}: notices saying ${key} was not saved`).toBeLessThanOrEqual(1);
		expect(of('info') + of('warning'), `after ${did}: ${key}'s kept notices`).toBeLessThanOrEqual(
			1
		);
	}
}

type Step = fc.Command<Model, Real>;

/** A write of `episode` for `user`'s list starts for the show `key`. */
class Start implements Step {
	constructor(
		readonly key: string,
		readonly episode: number,
		readonly user: string
	) {}
	check = () => true;
	run(m: Model, real: Real): void {
		model.start(m, this.key, this.episode, this.user);
		real.writeNotices.takeDownNotice(this.key);
		const notice = real.writeNotices.writeNotice(this.key, ['progress'], this.user);
		notice.sending({ progress: this.episode });
		real.notices.push(notice);
		compare(m, real, this.toString());
	}
	toString = () => `start(${this.key}, episode ${this.episode}, ${this.user})`;
}

/** A step on the `k`th of the writes it can be taken on: those still
 *  under way. */
abstract class OnWrite implements Step {
	constructor(readonly k: number) {}
	among(m: Model): Write[] {
		return open(m);
	}
	check(m: Model): boolean {
		return this.among(m).length > 0;
	}
	abstract act(m: Model, w: Write, notice: WriteNotices.WriteNotice, real: Real): void;
	abstract name: string;
	run(m: Model, real: Real): void {
		const ws = this.among(m);
		const w = ws[this.k % ws.length];
		this.act(m, w, real.notices[w.n], real);
		compare(m, real, `${this.name}(write ${w.n})`);
	}
	toString = () => `${this.name}(${this.k})`;
}

/** The tracker holds the write back: it waits with a busy notice. */
class Busy extends OnWrite {
	name = 'busy';
	act(m: Model, w: Write, notice: WriteNotices.WriteNotice, real: Real): void {
		model.busy(m, w);
		notice.busy(() => real.toasts.push({ kind: 'info', message: busyText(w.n), duration: null }));
	}
}

/** A try's connection dropped, and the write will be tried again. */
class Drop extends OnWrite {
	name = 'drop';
	act(m: Model, w: Write, notice: WriteNotices.WriteNotice): void {
		const takenOver = w.takenOver;
		model.drop(m, w);
		if (!takenOver) notice.retrying(retryingText(w.n));
	}
}

/** The last try dropped too: the write could not be saved. Only a
 *  write that dropped before gets here. */
class GiveUp extends OnWrite {
	name = 'give up';
	among(m: Model): Write[] {
		return open(m).filter((w) => w.drops > 0);
	}
	act(m: Model, w: Write, notice: WriteNotices.WriteNotice): void {
		const takenOver = w.takenOver;
		model.giveUp(m, w);
		if (!takenOver) notice.unsaved(unsavedText(w.n));
		notice.release();
	}
}

/** A try landed. */
class Land extends OnWrite {
	name = 'land';
	act(m: Model, w: Write, notice: WriteNotices.WriteNotice): void {
		model.land(m, w);
		notice.landed();
		notice.release();
	}
}

/** The tracker refused the write, or it failed some other way. */
class Refuse extends OnWrite {
	name = 'refuse';
	act(m: Model, w: Write, notice: WriteNotices.WriteNotice): void {
		release(m, w);
		notice.release();
	}
}

/** The viewer closes the `k`th notice on the stack. */
class Close implements Step {
	constructor(readonly k: number) {}
	check = (m: Model) => m.stack.length > 0;
	run(m: Model, real: Real): void {
		const at = this.k % m.stack.length;
		model.close(m, m.stack[at].tag);
		real.toasts.dismiss(real.toasts.items[at].id);
		compare(m, real, `close(notice ${at})`);
	}
	toString = () => `close(${this.k})`;
}

const index = fc.nat({ max: 7 });
const start = fc
	.tuple(fc.constantFrom(...KEYS), fc.integer({ min: 1, max: 5 }), fc.constantFrom(...USERS))
	.map(([key, episode, user]) => new Start(key, episode, user));
// Weighted towards the steps that keep writes going and notices up, so
// the runs reach the interleavings several writes and closes make: a
// write ends at its first give-up, landing or refusal.
const steps = fc.commands(
	[
		...[1, 2, 3, 4].map(() => start),
		...[1, 2, 3, 4].map(() => index.map((k) => new Drop(k))),
		...[1, 2, 3].map(() => index.map((k) => new Close(k))),
		...[1, 2].map(() => index.map((k) => new GiveUp(k))),
		index.map((k) => new Busy(k)),
		index.map((k) => new Land(k)),
		index.map((k) => new Refuse(k))
	],
	{ maxCommands: 40, size: 'max' }
);

/** Interleavings every run of the file goes through, besides the
 *  sampled ones: where closing a notice meets a later step of the same
 *  write or a newer one, and where newer writes that land do and do not
 *  cover one that could not be saved. */
const EXAMPLES: Step[][] = [
	// Closed, then a newer write, which drops: its own notice goes up.
	[
		new Start('anilist:1', 1, 'user-1'),
		new Drop(0),
		new Close(0),
		new Start('anilist:1', 2, 'user-1'),
		new Drop(1),
		new GiveUp(1)
	],
	// Closed, then held back by a rate limit, then dropped again: the
	// busy notice goes and nothing takes its place.
	[
		new Start('anilist:1', 1, 'user-1'),
		new Drop(0),
		new Close(0),
		new Busy(0),
		new Drop(0),
		new GiveUp(0)
	],
	// A write that could not be saved, then newer ones that land: one
	// for another account and one with a lower episode leave its notice,
	// one for the same account that covers its episode takes it down.
	[
		new Start('anilist:1', 3, 'user-2'),
		new Drop(0),
		new GiveUp(0),
		new Start('anilist:1', 3, 'user-1'),
		new Land(0),
		new Start('anilist:1', 2, 'user-2'),
		new Land(0),
		new Start('anilist:1', 4, 'user-2'),
		new Land(0)
	],
	// Closed while an older write's "not saved" notice for the show is up,
	// beside another show's: every try dropped, and that notice says so
	// where it stands.
	[
		new Start('mal:1', 1, 'user-1'),
		new Drop(0),
		new GiveUp(0),
		new Start('anilist:1', 1, 'user-1'),
		new Drop(0),
		new GiveUp(0),
		new Start('mal:1', 2, 'user-1'),
		new Drop(0),
		new Close(2),
		new GiveUp(0)
	]
];

describe('the notices of tracker writes, against the rule they state', () => {
	it('keep the toast stack as the model has it after every step', async () => {
		await fc.assert(
			fc.asyncProperty(steps, async (cmds) => {
				// The modules keep their notices in module state: each run
				// starts from fresh ones, sharing one fresh toast stack.
				vi.resetModules();
				const toasts = await import('$lib/toasts/store.svelte');
				const writeNotices = await import('./write-notices');
				fc.modelRun(
					() => ({
						model: { writes: [], stack: [], kept: new Map(), unsaved: new Map(), tags: 0 },
						real: { notices: [], writeNotices, toasts: toasts.toastStore }
					}),
					cmds
				);
			}),
			{ numRuns: 1000, examples: EXAMPLES.map((cmds): [Iterable<Step>] => [cmds]) }
		);
		// A thousand runs, each importing the modules afresh, take a few
		// seconds alone and more on a loaded machine: past the default
		// bound, which would fail the case for its speed.
	}, 60_000);
});
