// The notices a tracker write puts on the toast stack, held to a
// reference model over sampled interleavings of writes starting, held
// back by a rate limit, dropping, giving up after every try dropped,
// landing and being refused, and of the viewer closing any notice on
// the stack, for one show on two trackers, and two accounts.
//
// The steps drive `writeNotice` and `restackNotice` the way
// `saveWhenTrackerAllows` (`busy-save.ts`) does, for progress writes,
// the only ones whose drops it tells, and for list-editor writes of the
// show's status. A write's start takes over the older writes of its
// field, which wait no more, and puts the show's notice right; a rate
// limit's wait shows a busy notice, and a drop says the write is being
// tried again, only while no newer write has taken the write over; once
// every try dropped, a write not taken over says it could not be saved,
// and one taken over ends saying nothing; and a write that ends, landed
// or not, lets go of its notice. A newer write of the other field
// leaves the older write a field of its own, so both can be waiting at
// once, in either order.
//
// The model is the rule as `write-notices.ts`, `notice-stack.ts`,
// `unsaved-notices.ts` and `busy-notice.ts` state it. Each show has at
// most two notices up: the one its waiting writes have, busy or being
// tried again; and the one saying a write could not be saved. The first
// is that of the newest write still waiting — not taken over, not ended
// — with something to say, and not kept quiet by the viewer: put up
// when it becomes that write's, and left where it stands while it is.
// What a write has to say is its latest: a busy wait, or that it is
// being tried again, said once while it stands and kept to one notice
// over the drops that follow. The viewer closing a notice keeps its
// write quiet until it has something new to say, and for good once it
// was the notice that it was being tried again, though a busy wait of
// its own after that still shows. A write that could not be saved says
// so in its notice that it was being tried again where that stands as
// the show's, or else in the show's older notice saying so, or else in
// a new one; one such notice per show. No write's start takes that
// notice down: the viewer closes it, or a newer write for the same
// account lands that leaves nothing of the failed one missing, its
// episode not lower. After every step the toast stack, in order, is
// what the model says.

import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';

import type * as WriteNotices from './write-notices';
import type * as Toasts from '$lib/toasts/store.svelte';

// The shape the notices are held to here: a write's start restacks its
// show's notices, a write says whether it still waits, and a busy
// notice is handed what to call when the viewer closes it. The module
// is reached through this shape, so the property states the contract
// whether or not write-notices has it yet.
type Declared = Parameters<typeof WriteNotices.writeNotice>;
interface WriteNotice extends Omit<WriteNotices.WriteNotice, 'busy'> {
	busy(put: (onClose: () => void) => string): void;
}
interface Notices {
	restackNotice(key: string): void;
	writeNotice(
		key: Declared[0],
		declared: Declared[1],
		who: Declared[2],
		waiting: () => boolean
	): WriteNotice;
}

// The steps put up their own words: the messages, which the notices
// import for words of their own, are not read, and loading them again
// for every run would cost most of the run.
vi.mock('$lib/paraglide/messages', () => ({ m: {} }));

/** The trackers and shows the writes are for: one show, on two
 *  trackers, whose notices stand apart and side by side. */
const KEYS = ['anilist:1', 'mal:1'] as const;
const USERS = ['user-1', 'user-2'] as const;

/** What a write sets: the episode, or the status alone. */
type Field = 'progress' | 'status';

type Kind = 'info' | 'warning' | 'error';

/** A notice on the model's stack. */
interface Shown {
	tag: number;
	kind: Kind;
	text: string;
}

/** What a write has to say, numbered so a later saying of the same kind
 *  is told apart from the earlier one. */
interface Say {
	busy: boolean;
	n: number;
}

/** One write, as the model follows it. */
interface Write {
	n: number;
	key: string;
	user: string;
	field: Field;
	episode: number;
	/** A newer write of the show took its field over. */
	takenOver: boolean;
	ended: boolean;
	drops: number;
	say: Say | null;
	/** The viewer closed what it says. */
	quiet: boolean;
	/** The viewer closed its notice that it was being tried again. */
	silenced: boolean;
}

interface Model {
	writes: Write[];
	stack: Shown[];
	/** Per show, the notice its waiting writes have: whose, and which. */
	up: Map<string, { tag: number; by: number; say: Say }>;
	/** Per show, the notice saying a write could not be saved, and that
	 *  write. */
	unsaved: Map<string, { tag: number; by: number }>;
	tags: number;
	says: number;
}

interface Real {
	notices: WriteNotice[];
	/** The writes started, in order: what a write's own waiting is read
	 *  from, as `busy-save.ts` reads it from its ledger. */
	started: { key: string; field: Field }[];
	writeNotices: Notices;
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

const waiting = (w: Write) => !w.ended && !w.takenOver;

/** The show's notice made right: the newest waiting write's, with
 *  something to say and not kept quiet, put up unless it stands. */
function restack(m: Model, key: string): void {
	const next = m.writes
		.filter((w) => w.key === key && waiting(w) && w.say !== null && !w.quiet)
		.at(-1);
	const up = m.up.get(key);
	if (up && next && up.by === next.n && up.say === next.say) return;
	if (up) remove(m, up.tag);
	m.up.delete(key);
	if (!next?.say) return;
	const tag = next.say.busy
		? show(m, 'info', busyText(next.n))
		: show(m, 'warning', retryingText(next.n));
	m.up.set(key, { tag, by: next.n, say: next.say });
}

function end(m: Model, w: Write): void {
	w.ended = true;
	restack(m, w.key);
}

const model = {
	start(m: Model, key: string, field: Field, episode: number, user: string): void {
		for (const w of m.writes) if (w.key === key && w.field === field) w.takenOver = true;
		m.writes.push({
			n: m.writes.length,
			key,
			user,
			field,
			episode,
			takenOver: false,
			ended: false,
			drops: 0,
			say: null,
			quiet: false,
			silenced: false
		});
		restack(m, key);
	},
	busy(m: Model, w: Write): void {
		w.say = { busy: true, n: ++m.says };
		w.quiet = false;
		restack(m, w.key);
	},
	drop(m: Model, w: Write): void {
		w.drops += 1;
		if (w.takenOver || (w.say && !w.say.busy)) return;
		w.say = { busy: false, n: ++m.says };
		w.quiet = w.silenced;
		restack(m, w.key);
	},
	giveUp(m: Model, w: Write): void {
		if (!w.takenOver) {
			const up = m.up.get(w.key);
			const own = up?.by === w.n && !up.say.busy ? up.tag : null;
			if (own !== null) m.up.delete(w.key);
			const older = m.unsaved.get(w.key);
			let tag: number;
			if (own !== null) {
				tag = own;
				if (older) remove(m, older.tag);
			} else if (older) {
				tag = older.tag;
			} else {
				tag = show(m, 'error', unsavedText(w.n));
			}
			const shown = m.stack.find((s) => s.tag === tag)!;
			shown.kind = 'error';
			shown.text = unsavedText(w.n);
			m.unsaved.set(w.key, { tag, by: w.n });
			w.say = null;
			restack(m, w.key);
		}
		end(m, w);
	},
	land(m: Model, w: Write): void {
		const failed = m.unsaved.get(w.key);
		if (failed) {
			const f = m.writes[failed.by];
			const covers = f.field === w.field && (f.field === 'status' || w.episode >= f.episode);
			if (f.n < w.n && f.user === w.user && covers) {
				remove(m, failed.tag);
				m.unsaved.delete(w.key);
			}
		}
		end(m, w);
	},
	close(m: Model, tag: number): void {
		remove(m, tag);
		for (const [key, up] of m.up) {
			if (up.tag !== tag) continue;
			m.up.delete(key);
			const w = m.writes[up.by];
			if (w.say === up.say) w.quiet = true;
			if (!up.say.busy) w.silenced = true;
			restack(m, key);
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
	// saved, nor more than one its waiting writes have.
	for (const key of KEYS) {
		const of = (kind: Kind) =>
			real.toasts.items.filter((t) => {
				const n = Number(t.message.split(' ').at(-1));
				return t.kind === kind && m.writes[n]?.key === key;
			}).length;
		expect(of('error'), `after ${did}: notices saying ${key} was not saved`).toBeLessThanOrEqual(1);
		expect(
			of('info') + of('warning'),
			`after ${did}: ${key}'s waiting notices`
		).toBeLessThanOrEqual(1);
	}
}

type Step = fc.Command<Model, Real>;

/** A write for `user`'s list starts for the show `key`: of `episode`,
 *  or of a status alone. */
class Start implements Step {
	constructor(
		readonly key: string,
		readonly field: Field,
		readonly episode: number,
		readonly user: string
	) {}
	check = () => true;
	run(m: Model, real: Real): void {
		model.start(m, this.key, this.field, this.episode, this.user);
		const n = real.started.length;
		const { key, field } = this;
		real.started.push({ key, field });
		real.writeNotices.restackNotice(key);
		// Waiting until a newer write of the show takes its field over.
		const waiting = () =>
			!real.started.slice(n + 1).some((s) => s.key === key && s.field === field);
		const notice = real.writeNotices.writeNotice(key, [field], this.user, waiting);
		notice.sending(field === 'progress' ? { progress: this.episode } : { status: 'on_hold' });
		real.notices.push(notice);
		compare(m, real, this.toString());
	}
	toString = () =>
		this.field === 'progress'
			? `start(${this.key}, episode ${this.episode}, ${this.user})`
			: `start(${this.key}, status, ${this.user})`;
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
	abstract act(m: Model, w: Write, notice: WriteNotice, real: Real): void;
	abstract name: string;
	run(m: Model, real: Real): void {
		const ws = this.among(m);
		const w = ws[this.k % ws.length];
		this.act(m, w, real.notices[w.n], real);
		compare(m, real, `${this.name}(write ${w.n})`);
	}
	toString = () => `${this.name}(${this.k})`;
}

/** The tracker holds the write back: it waits with a busy notice. A
 *  write taken over ends at its first look, and says nothing. */
class Busy extends OnWrite {
	name = 'busy';
	among(m: Model): Write[] {
		return open(m).filter((w) => !w.takenOver);
	}
	act(m: Model, w: Write, notice: WriteNotice, real: Real): void {
		model.busy(m, w);
		notice.busy((onClose) =>
			real.toasts.push({ kind: 'info', message: busyText(w.n), duration: null, onClose })
		);
	}
}

/** A try's connection dropped, and the progress write will be tried
 *  again. */
class Drop extends OnWrite {
	name = 'drop';
	among(m: Model): Write[] {
		return open(m).filter((w) => w.field === 'progress');
	}
	act(m: Model, w: Write, notice: WriteNotice): void {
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
	act(m: Model, w: Write, notice: WriteNotice): void {
		const takenOver = w.takenOver;
		model.giveUp(m, w);
		if (!takenOver) notice.unsaved(unsavedText(w.n));
		notice.release();
	}
}

/** A try landed. */
class Land extends OnWrite {
	name = 'land';
	act(m: Model, w: Write, notice: WriteNotice): void {
		model.land(m, w);
		notice.landed();
		notice.release();
	}
}

/** The tracker refused the write, or it failed some other way. */
class Refuse extends OnWrite {
	name = 'refuse';
	act(m: Model, w: Write, notice: WriteNotice): void {
		end(m, w);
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
	.map(([key, episode, user]) => new Start(key, 'progress', episode, user));
const statusStart = fc
	.tuple(fc.constantFrom(...KEYS), fc.constantFrom(...USERS))
	.map(([key, user]) => new Start(key, 'status', 0, user));
// Weighted towards the steps that keep writes going and notices up and
// that end them saying so, and run long, so the runs reach the
// interleavings several writes and closes make: a write ends at its
// first give-up, landing or refusal, and the paths where a closed notice
// meets a later give-up beside another notice saying a write could not
// be saved take a dozen steps on one show.
const steps = fc.commands(
	[
		...[1, 2, 3].map(() => start),
		statusStart,
		...[1, 2, 3, 4].map(() => index.map((k) => new Drop(k))),
		...[1, 2, 3, 4].map(() => index.map((k) => new Close(k))),
		...[1, 2, 3, 4].map(() => index.map((k) => new GiveUp(k))),
		index.map((k) => new Busy(k)),
		index.map((k) => new Land(k)),
		index.map((k) => new Refuse(k))
	],
	{ maxCommands: 200, size: 'max' }
);

/** Interleavings every run of the file goes through, besides the
 *  sampled ones: where closing a notice meets a later step of the same
 *  write or a newer one, where an older write still waiting meets a
 *  newer one's start or notice, in either order, and where newer writes
 *  that land do and do not cover one that could not be saved. */
const EXAMPLES: Step[][] = [
	// Closed, then a newer write, which drops: its own notice goes up.
	[
		new Start('anilist:1', 'progress', 1, 'user-1'),
		new Drop(0),
		new Close(0),
		new Start('anilist:1', 'progress', 2, 'user-1'),
		new Drop(1),
		new GiveUp(1)
	],
	// An older write of the show's status is held back while a newer
	// progress write's notice stands, which stays; the older write's
	// countdown is up as soon as the newer one's has gone.
	[
		new Start('anilist:1', 'status', 0, 'user-1'),
		new Start('anilist:1', 'progress', 1, 'user-1'),
		new Busy(1),
		new Busy(0),
		new Land(1),
		new Land(0)
	],
	// An older write of the show's status is held back; a newer progress
	// write starts and lands at once: the older countdown never leaves.
	[
		new Start('anilist:1', 'status', 0, 'user-1'),
		new Busy(0),
		new Start('anilist:1', 'progress', 1, 'user-1'),
		new Land(1),
		new Land(0)
	],
	// An older progress write drops while a newer status write's notice
	// stands, which stays; the older one says it is being tried again as
	// soon as the newer one's has gone.
	[
		new Start('anilist:1', 'progress', 1, 'user-1'),
		new Start('anilist:1', 'status', 0, 'user-1'),
		new Busy(1),
		new Drop(0),
		new Land(1),
		new GiveUp(0)
	],
	// A progress write is tried again; a newer status write starts and
	// lands at once: the notice stays where it is, and says in place that
	// the write could not be saved.
	[
		new Start('anilist:1', 'progress', 1, 'user-1'),
		new Drop(0),
		new Start('anilist:1', 'status', 0, 'user-1'),
		new Land(1),
		new GiveUp(0)
	],
	// The viewer closes the newer write's countdown: the older write,
	// still waiting, has its own up at once.
	[
		new Start('anilist:1', 'status', 0, 'user-1'),
		new Busy(0),
		new Start('anilist:1', 'progress', 1, 'user-1'),
		new Busy(1),
		new Close(0),
		new Land(1),
		new Land(0)
	],
	// Closed, then held back by a rate limit, then dropped again: the
	// busy notice goes and nothing takes its place.
	[
		new Start('anilist:1', 'progress', 1, 'user-1'),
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
		new Start('anilist:1', 'progress', 3, 'user-2'),
		new Drop(0),
		new GiveUp(0),
		new Start('anilist:1', 'progress', 3, 'user-1'),
		new Land(0),
		new Start('anilist:1', 'progress', 2, 'user-2'),
		new Land(0),
		new Start('anilist:1', 'progress', 4, 'user-2'),
		new Land(0)
	],
	// Closed while an older write's "not saved" notice for the show is up,
	// beside another show's: every try dropped, and that notice says so
	// where it stands.
	[
		new Start('mal:1', 'progress', 1, 'user-1'),
		new Drop(0),
		new GiveUp(0),
		new Start('anilist:1', 'progress', 1, 'user-1'),
		new Drop(0),
		new GiveUp(0),
		new Start('mal:1', 'progress', 2, 'user-1'),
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
						model: {
							writes: [],
							stack: [],
							up: new Map(),
							unsaved: new Map(),
							tags: 0,
							says: 0
						},
						real: {
							notices: [],
							started: [],
							writeNotices: writeNotices as unknown as Notices,
							toasts: toasts.toastStore
						}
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
