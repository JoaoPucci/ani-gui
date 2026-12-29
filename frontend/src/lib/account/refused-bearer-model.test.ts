import { afterEach, describe, it, vi } from 'vitest';
import fc from 'fast-check';
import type { PersistedAccount, Tokens } from './types';
import type * as AccountApi from './api';
import type { PersistAccountResult } from './bridge';

// What the app does with a bearer a tracker refused, held to a reference
// model over sampled interleavings of refusals, the bearer's reader
// renewing a sign-in near its expiry, renewals and their saves landing,
// failing or being overtaken, a sign-in under way, a disconnect, and the
// clock moving, against the real account store with only the bridge
// calls stood in.
//
// The model is the rule as `refused-bearer.ts`, `read-refusal.ts`,
// `fresh-bearer.ts` and `renewals-in-flight.ts` state it: a refusal of
// a bearer the sign-in does not hold, or of one refused while the
// account is changing, changes nothing; refusals of one bearer share
// one handling, which waits for a renewal the reader has under way and
// a reader waits for in turn; a sign-in with no refresh token ends; a
// renewal on refusal that fails, or whose save fails, ends it, saying
// why, and a reader's that fails only says why; a renewal the account
// changed under is dropped, saved or not; and the bearer a refusal
// renewed to, refused in turn under five minutes on a clock that has
// not gone back, ends the sign-in rather than renewing again.

const { refreshTokens, persistAccount } = vi.hoisted(() => ({
	refreshTokens: vi.fn<typeof AccountApi.refreshTokens>(),
	persistAccount: vi.fn<typeof AccountApi.persistAccount>()
}));
vi.mock('./api', async (importOriginal) => ({
	// The real AccountApiError: renewal-failure reads failures by it.
	...(await importOriginal<typeof import('./api')>()),
	refreshTokens,
	persistAccount
}));

import { accountStore } from './store.svelte';
import { AccountApiError } from './api';
import { __resetInFlightRefreshes, bearerRefusedFor, freshBearerFor } from './fresh-bearer';
import type { RenewalFailure } from './renewal-failure';
import { wire } from '$lib/testing/wire-answers';
import type { AniErrorPayload } from '../api';

const WINDOW_MS = 5 * 60_000;
const SKEW_S = 120;
const T0 = 1_900_000_000_000;
const FAR_S = 4_000_000_000;
const PENDING = '<pending>';

/** A renewal's failure, as the bridge reports it. */
const FAILURES: Record<'rejected' | 'unreachable', () => AccountApiError> = {
	rejected: () =>
		new AccountApiError(
			401,
			wire<AniErrorPayload>({ kind: 'refresh_rejected', key: 'error.account.refresh_rejected' })
		),
	unreachable: () =>
		new AccountApiError(
			502,
			wire<AniErrorPayload>({ kind: 'network', key: 'error.network.unreachable' })
		)
};

type Kind = 'connected' | 'expired' | 'disconnected' | 'connecting';
type Renewed = 'refreshed' | 'superseded' | { failed: RenewalFailure };

interface Account {
	bearer: string;
	renewable: boolean;
	/** Expiry, in epoch seconds. */
	expiry: number;
}

interface Refusal {
	gen: number;
	bearer: string;
	/** The reader's renewal it waits for before it is handled. */
	awaiting: Exchange | null;
	/** Reads waiting for it. */
	readers: number[];
}

interface Exchange {
	kind: 'read' | 'refusal';
	/** The account generation it started under. */
	gen: number;
	account: Account;
	minted: string | null;
	refusal: Refusal | null;
	readers: number[];
}

interface Model {
	kind: Kind;
	account: Account | null;
	gen: number;
	changing: boolean;
	now: number;
	exchanging: Exchange[];
	saving: Exchange[];
	/** The reader's renewal under way, as `renewals` holds it. */
	reading: Exchange | null;
	/** The refusal being handled, as `refusals` holds it. */
	refusal: Refusal | null;
	issued: { bearer: string; gen: number; at: number } | null;
	exchanges: number;
	saves: number;
	failure: RenewalFailure | null;
	reads: (string | null)[];
	/** The sign-in a sign-in under way replaces, to put back if it fails. */
	before: { kind: Kind; account: Account | null } | null;
	held: string[];
	minted: number;
}

interface Pending<T> {
	resolve: (value: T) => void;
	reject: (error: unknown) => void;
}

interface Real {
	exchanging: Pending<Tokens>[];
	saving: Pending<PersistAccountResult>[];
	reads: (string | null)[];
}

/** Every promise the step started has run as far as it can. */
const settled = () => new Promise<void>((r) => setTimeout(r, 0));

const bearerOf = (m: Model) =>
	m.kind === 'connected' || m.kind === 'expired' ? (m.account?.bearer ?? null) : null;

function persisted(a: Account): PersistedAccount {
	return {
		access_token: a.bearer,
		refresh_token: a.renewable ? `rt-${a.bearer}` : null,
		expires_at_epoch_s: a.expiry,
		user_id: 'u',
		username: 'name',
		avatar_url: null
	};
}

function connect(m: Model, account: Account): void {
	Object.assign(m, { kind: 'connected', account, gen: m.gen + 1, changing: false, failure: null });
	m.held.push(account.bearer);
}

function expire(m: Model, account: Account | null = m.account): void {
	Object.assign(m, { kind: 'expired', account, gen: m.gen + 1, changing: false });
}

/** Whether `bearer` is the sign-in's, connected and not changing. */
const applies = (m: Model, bearer: string) =>
	m.kind === 'connected' && !m.changing && m.account?.bearer === bearer;

function settleRefusal(m: Model, r: Refusal): void {
	if (m.refusal === r) m.refusal = null;
	for (const i of r.readers) m.reads[i] = bearerOf(m);
}

/** A refusal handled: the loop's end, or a renewal, or nothing. */
function handle(m: Model, r: Refusal): void {
	const i = m.issued;
	const elapsed = i ? m.now - i.at : -1;
	if (i && i.bearer === r.bearer && i.gen === m.gen && elapsed >= 0 && elapsed < WINDOW_MS) {
		if (applies(m, r.bearer)) {
			expire(m);
			m.failure = 'rejected';
		}
		return settleRefusal(m, r);
	}
	if (!applies(m, r.bearer) || !m.account) return settleRefusal(m, r);
	if (!m.account.renewable) {
		expire(m);
		return settleRefusal(m, r);
	}
	m.exchanges += 1;
	m.exchanging.push({
		kind: 'refusal',
		gen: m.gen,
		account: m.account,
		minted: null,
		refusal: r,
		readers: []
	});
}

function finish(m: Model, x: Exchange, how: Renewed): void {
	if (x.kind === 'read') {
		if (m.reading === x) m.reading = null;
		let value = x.account.bearer;
		if (how === 'refreshed' && x.minted) {
			connect(m, { bearer: x.minted, renewable: true, expiry: FAR_S });
			value = x.minted;
		} else if (how !== 'refreshed' && how !== 'superseded') m.failure = how.failed;
		for (const i of x.readers) m.reads[i] = value;
		// A refusal that waited for this renewal is handled now.
		const r = m.refusal;
		if (r && r.awaiting === x) {
			r.awaiting = null;
			handle(m, r);
		}
		return;
	}
	const r = x.refusal;
	if (how === 'refreshed' && x.minted) {
		connect(m, { bearer: x.minted, renewable: true, expiry: FAR_S });
		m.issued = { bearer: x.minted, gen: m.gen, at: m.now };
	} else if (how !== 'refreshed' && how !== 'superseded') {
		expire(m);
		m.failure = how.failed;
	}
	if (r) settleRefusal(m, r);
}

const model = {
	refuse(m: Model, bearer: string): void {
		if (m.kind !== 'connected' || m.account?.bearer !== bearer) return;
		const p = m.refusal;
		if (p && p.gen === m.gen && p.bearer === bearer) return;
		const reading = m.reading && m.reading.gen === m.gen ? m.reading : null;
		const r: Refusal = { gen: m.gen, bearer, awaiting: reading, readers: [] };
		m.refusal = r;
		if (!reading) handle(m, r);
	},
	read(m: Model): void {
		const i = m.reads.push(PENDING) - 1;
		if (m.kind !== 'connected' || !m.account || m.changing) {
			m.reads[i] = bearerOf(m);
			return;
		}
		if (m.reading && m.reading.gen === m.gen) return void m.reading.readers.push(i);
		if (m.refusal && m.refusal.gen === m.gen) return void m.refusal.readers.push(i);
		const a = m.account;
		const near = a.renewable && a.expiry > 0 && a.expiry - Math.floor(m.now / 1000) <= SKEW_S;
		if (!near) {
			m.reads[i] = a.bearer;
			return;
		}
		const x: Exchange = {
			kind: 'read',
			gen: m.gen,
			account: a,
			minted: null,
			refusal: null,
			readers: [i]
		};
		m.exchanges += 1;
		m.exchanging.push(x);
		m.reading = x;
	},
	/** The `k`th exchange out answers; `null` when none is out. */
	land(m: Model, k: number, outcome: 'ok' | 'rejected' | 'unreachable'): number | null {
		if (m.exchanging.length === 0) return null;
		const at = k % m.exchanging.length;
		const [x] = m.exchanging.splice(at, 1);
		x.minted = `renewed-${++m.minted}`;
		if (x.gen !== m.gen) finish(m, x, 'superseded');
		else if (outcome !== 'ok') finish(m, x, { failed: outcome });
		else {
			m.saves += 1;
			m.saving.push(x);
		}
		return at;
	},
	/** The `k`th save under way settles; `null` when none is. */
	save(m: Model, k: number, outcome: 'ok' | 'fails' | 'throws'): number | null {
		if (m.saving.length === 0) return null;
		const at = k % m.saving.length;
		const [x] = m.saving.splice(at, 1);
		if (x.gen !== m.gen) finish(m, x, 'superseded');
		else finish(m, x, outcome === 'ok' ? 'refreshed' : { failed: 'unknown' });
		return at;
	}
};

async function compare(m: Model, real: Real, did: string): Promise<void> {
	await settled();
	const state = accountStore.byProvider.mal;
	const seen = {
		kind: state.kind,
		bearer:
			state.kind === 'connected' || state.kind === 'expired' ? state.account.access_token : null,
		exchanges: refreshTokens.mock.calls.length,
		saves: persistAccount.mock.calls.length,
		failure: accountStore.renewalFailure.mal,
		reads: real.reads
	};
	const want = {
		kind: m.kind,
		bearer: bearerOf(m),
		exchanges: m.exchanges,
		saves: m.saves,
		failure: m.failure,
		reads: m.reads
	};
	if (JSON.stringify(seen) !== JSON.stringify(want))
		throw new Error(`${did}: ${JSON.stringify(seen)}, model ${JSON.stringify(want)}`);
}

type Step = fc.AsyncCommand<Model, Real>;

/** A tracker refuses a call's bearer: the one held now, or an older one. */
class Refuse implements Step {
	constructor(readonly older: number | null) {}
	check = () => true;
	#bearer(m: Model): string {
		const held = bearerOf(m);
		if (this.older === null) return held ?? 'never-held';
		const old = m.held.filter((b) => b !== held);
		return old.length ? old[this.older % old.length] : 'never-held';
	}
	async run(m: Model, real: Real): Promise<void> {
		const bearer = this.#bearer(m);
		model.refuse(m, bearer);
		void bearerRefusedFor('mal', bearer);
		await compare(m, real, `${this} of ${bearer}`);
	}
	toString = () => (this.older === null ? 'refuse(held)' : `refuse(older ${this.older})`);
}

/** A call asks for the bearer to send. */
class Read implements Step {
	check = () => true;
	async run(m: Model, real: Real): Promise<void> {
		model.read(m);
		const i = real.reads.push(PENDING) - 1;
		void freshBearerFor('mal').then((b) => (real.reads[i] = b));
		await compare(m, real, this.toString());
	}
	toString = () => 'read';
}

/** One of the renewals out answers: new tokens, or a failure. */
class Land implements Step {
	constructor(
		readonly k: number,
		readonly outcome: 'ok' | 'rejected' | 'unreachable'
	) {}
	check = () => true;
	async run(m: Model, real: Real): Promise<void> {
		const minted = `renewed-${m.minted + 1}`;
		const at = model.land(m, this.k, this.outcome);
		if (at !== null) {
			const [x] = real.exchanging.splice(at, 1);
			if (this.outcome === 'ok')
				x.resolve({
					access_token: minted,
					refresh_token: `rt-${minted}`,
					expires_at_epoch_s: FAR_S
				});
			else x.reject(FAILURES[this.outcome]());
		}
		await compare(m, real, this.toString());
	}
	toString = () => `land(${this.k}, ${this.outcome})`;
}

/** One of the saves of a renewed sign-in settles. */
class Save implements Step {
	constructor(
		readonly k: number,
		readonly outcome: 'ok' | 'fails' | 'throws'
	) {}
	check = () => true;
	async run(m: Model, real: Real): Promise<void> {
		const at = model.save(m, this.k, this.outcome);
		if (at !== null) {
			const [x] = real.saving.splice(at, 1);
			if (this.outcome === 'ok') x.resolve({ ok: true });
			else if (this.outcome === 'fails') x.resolve({ ok: false, kind: 'io_error' });
			else x.reject(new Error('keyring gone'));
		}
		await compare(m, real, this.toString());
	}
	toString = () => `save(${this.k}, ${this.outcome})`;
}

/** The viewer starts signing in, from any state but a sign-in under way. */
class SignInBegins implements Step {
	check = (m: Readonly<Model>) => m.kind !== 'connecting';
	async run(m: Model, real: Real): Promise<void> {
		m.before = { kind: m.kind, account: m.account };
		Object.assign(m, { kind: 'connecting', gen: m.gen + 1, changing: false });
		accountStore.setConnecting('mal');
		await compare(m, real, this.toString());
	}
	toString = () => 'sign-in begins';
}

/** The sign-in under way ends: with a refresh token (MyAnimeList) or
 *  without (AniList), its token near expiry or not; or it fails, and
 *  what it replaced is put back as a failed connect puts it back. */
class SignInEnds implements Step {
	constructor(readonly how: 'renewable' | 'renewable, near expiry' | 'not renewable' | 'fails') {}
	check = (m: Readonly<Model>) => m.kind === 'connecting';
	async run(m: Model, real: Real): Promise<void> {
		if (this.how === 'fails') {
			const before = m.before;
			if (before?.kind === 'expired' && before.account) {
				expire(m, before.account);
				accountStore.setExpired('mal', persisted(before.account));
			} else {
				Object.assign(m, {
					kind: 'disconnected',
					account: null,
					gen: m.gen + 1,
					failure: null
				});
				accountStore.setDisconnected('mal');
			}
		} else {
			const account: Account = {
				bearer: `signed-in-${++m.minted}`,
				renewable: this.how !== 'not renewable',
				expiry: this.how === 'renewable, near expiry' ? Math.floor(m.now / 1000) + 60 : FAR_S
			};
			connect(m, account);
			accountStore.setConnected('mal', persisted(account));
		}
		await compare(m, real, this.toString());
	}
	toString = () => `sign-in ends (${this.how})`;
}

/** A disconnect of a sign-in starts; it finishes later. */
class Disconnect implements Step {
	constructor(readonly part: 'begins' | 'ends') {}
	check = (m: Readonly<Model>) =>
		this.part === 'begins'
			? !m.changing && (m.kind === 'connected' || m.kind === 'expired')
			: m.changing;
	async run(m: Model, real: Real): Promise<void> {
		if (this.part === 'begins') {
			Object.assign(m, { gen: m.gen + 1, changing: true });
			accountStore.beginAccountChange('mal');
		} else {
			Object.assign(m, {
				kind: 'disconnected',
				account: null,
				gen: m.gen + 1,
				changing: false,
				failure: null
			});
			accountStore.setDisconnected('mal');
		}
		await compare(m, real, this.toString());
	}
	toString = () => `disconnect ${this.part}`;
}

/** The clock moves to a moment against the last renewal on refusal (or
 *  against now, if there was none): a millisecond before it, at it,
 *  just inside five minutes, at five minutes, an hour either side. */
class Clock implements Step {
	constructor(readonly offset: number) {}
	check = () => true;
	async run(m: Model, real: Real): Promise<void> {
		m.now = (m.issued?.at ?? m.now) + this.offset;
		vi.setSystemTime(m.now);
		await compare(m, real, this.toString());
	}
	toString = () => `clock(${this.offset})`;
}

const refuseHeld = fc.constant(new Refuse(null));
const land = fc
	.tuple(
		fc.nat({ max: 3 }),
		fc.constantFrom('ok' as const, 'rejected' as const, 'unreachable' as const)
	)
	.map(([k, outcome]) => new Land(k, outcome));
const save = fc
	.tuple(fc.nat({ max: 3 }), fc.constantFrom('ok' as const, 'fails' as const, 'throws' as const))
	.map(([k, outcome]) => new Save(k, outcome));
const clock = fc
	.constantFrom(-3_600_000, -1, 0, WINDOW_MS - 1, WINDOW_MS, 3_600_000)
	.map((offset) => new Clock(offset));

// The refusal of the bearer held, a renewal landing, its save and the
// clock are listed more than once, so that a renewal on refusal saved
// and refused again at each of the clock's moments comes up often.
const steps = fc.commands(
	[
		refuseHeld,
		refuseHeld,
		refuseHeld,
		fc.nat({ max: 3 }).map((i) => new Refuse(i)),
		fc.constant(new Read()),
		land,
		land,
		save,
		save,
		fc.constant(new SignInBegins()),
		fc
			.constantFrom(
				'renewable' as const,
				'renewable, near expiry' as const,
				'not renewable' as const,
				'fails' as const
			)
			.map((how) => new SignInEnds(how)),
		fc.constantFrom('begins' as const, 'ends' as const).map((part) => new Disconnect(part)),
		clock,
		clock
	],
	{ maxCommands: 30, size: 'max' }
);

// The same model over the renewal on refusal and the clock alone: each
// refusal of a renewed bearer meets every moment of the loop window.
const loopSteps = fc.commands(
	[
		refuseHeld,
		fc.nat({ max: 1 }).map((k) => new Land(k, 'ok')),
		fc.nat({ max: 1 }).map((k) => new Save(k, 'ok')),
		clock
	],
	{ maxCommands: 16, size: 'max' }
);

function setup(near: boolean): () => { model: Model; real: Real } {
	return () => {
		__resetInFlightRefreshes();
		vi.setSystemTime(T0);
		const real: Real = { exchanging: [], saving: [], reads: [] };
		refreshTokens.mockReset();
		refreshTokens.mockImplementation(
			() => new Promise<Tokens>((resolve, reject) => real.exchanging.push({ resolve, reject }))
		);
		persistAccount.mockReset();
		persistAccount.mockImplementation(
			() => new Promise((resolve, reject) => real.saving.push({ resolve, reject }))
		);
		const first: Account = {
			bearer: 'first',
			renewable: true,
			expiry: near ? Math.floor(T0 / 1000) + 60 : FAR_S
		};
		accountStore.setConnected('mal', persisted(first));
		const m: Model = {
			kind: 'connected',
			account: first,
			gen: 0,
			changing: false,
			now: T0,
			exchanging: [],
			saving: [],
			reading: null,
			refusal: null,
			issued: null,
			exchanges: 0,
			saves: 0,
			failure: null,
			reads: [],
			before: null,
			held: ['first'],
			minted: 0
		};
		return { model: m, real };
	};
}

afterEach(() => {
	vi.useRealTimers();
	__resetInFlightRefreshes();
});

describe('a refused bearer against its model', () => {
	it('renews at most once per bearer, shares renewals with the reader, ends the sign-in on a quick second refusal, and ignores bearers not held', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		await fc.assert(
			fc.asyncProperty(fc.boolean(), steps, async (near, cmds) => {
				await fc.asyncModelRun(setup(near), cmds);
			}),
			{ numRuns: 500 }
		);
	}, 120_000);

	it('ends the sign-in only for its renewed bearer refused under five minutes on a clock that has not gone back', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		await fc.assert(
			fc.asyncProperty(loopSteps, async (cmds) => {
				await fc.asyncModelRun(setup(false), cmds);
			}),
			{ numRuns: 300 }
		);
	}, 120_000);
});
