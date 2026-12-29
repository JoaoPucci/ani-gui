// Shared setup for the route-level acceptance tier.
//
// Two fakes and nothing else, so a scenario exercises the real
// modules between them:
//
//   - MSW owns the HTTP boundary. The renderer reaches the Rust
//     sidecar over `fetch()` against a localhost origin, so an
//     interceptor is enough — there is no IPC to stub for data.
//   - `window.aniGui` is the preload bridge, which MSW cannot reach.
//     Only the members a route actually touches are faked; anything
//     else should fail loudly rather than silently return undefined.

import { AsyncLocalStorage } from 'node:async_hooks';
import { afterAll, afterEach, aroundEach, beforeAll, beforeEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';

import { installElementAnimateStub } from './stubs/element-animate';
import { isSession } from './session-contract';
import { forgetAnswers } from '../../src/lib/watch-order/session-memo';
import { accountStore } from '../../src/lib/account/store.svelte';
import { __resetGuessPlaysForTests } from '../../src/lib/history/guess-plays';
import { sessionLooks } from '../../src/lib/history/look-book';
import {
	sessionAnswers,
	sessionFloors,
	sessionPages,
	sessionVisitFloors
} from '../../src/lib/history/airing-answers';
import { __resetSettingsWritesForTests } from '../../src/lib/settings/write-chain';
import { __resetPendingWritesForTests } from '../../src/lib/settings/pending-writes';
import { candidates, cardLines, verdict } from '../../src/test/link-rules-fake';
import { heroPick } from '../../src/test/hero-pick-fake';
import { fakeOtherAudio, fakeSteps, otherAudioBatch } from '../../src/test/steps-fake';
import type { OtherAudio, OtherAudioAsk, Steps, StepsAsks } from '../../src/lib/availability/steps';
import type { AvailabilityBatchResponse } from '../../src/lib/api';
import type {
	CandidatesRequest,
	CardLineRow,
	KitsuAnimeRef,
	VerdictRequest
} from '../../src/lib/api';

import type { SessionSubtitle } from '../../src/lib/api';
import type { CardLine, LinkCandidate, LinkVerdict } from '../../src/lib/api';
import type { HeroPick, HeroPickBody, HeroWalkView } from '../../src/lib/api';
import { errorAnswer } from '../answers';
// Before any component mounts. See the stub for why happy-dom needs
// it and why only post-mount DOM changes trip over its absence.
installElementAnimateStub();

/**
 * The origin every handler is written against. Real runs discover a
 * random port from the preload bridge; a test pins it so the handlers
 * can use absolute URLs.
 */
export const API_BASE = 'http://127.0.0.1:31337';

/**
 * Requests pages send on the side of what most scenarios describe,
 * answered as a backend that is not there: a network failure, which
 * is what every one of them got before a request no handler answered
 * failed its scenario. Each page already treats that failure as
 * "nothing to show", so naming them here changes no scenario; it only
 * keeps them from counting as undescribed. A scenario that cares
 * about one installs its own handler, which takes precedence.
 *
 * - the download folder the detail and play pages show beside the
 *   download action;
 * - a show's watch history, which the detail page reads for resume;
 * - the watch-order answers the show page's strip, the player's Up
 *   next card and a Continue card at a finale read (and its rail,
 *   which Home reads whenever it has rows), and the first hop of a
 *   show's franchise walk;
 * - the whole history, which a guessed Continue session's player reads
 *   to ask whether the card's row is still a guess (and, failing,
 *   offers nothing);
 * - the title search a page runs to name a show's provider entry;
 * - the backend's answer to which of a guessed Continue row's hits the
 *   row rules out, which a failed call answers with none;
 * - the availability reads and warms the home and list rows send, the
 *   seed the search page sends before it checks its cards and Home
 *   sends for its Continue rows matched by title, and the warm of the
 *   Continue strip's stills and banners Home sends;
 * - a signed-in tracker list a list row reads;
 * - where Settings finds the External player type's standard program,
 *   which the hint then names without a location;
 * - the feature tips the layout asks for once at launch, which a
 *   failed read answers with none, and the Debug page's list of them,
 *   which then says it could not read them;
 * - the Debug page's flag overrides, answered as a release's backend
 *   answers them, which has no such route (404): the page then shows no
 *   overrides section;
 * - the player's source label, answered as a release's backend answers
 *   it, which has no such route (404): the player then draws no label;
 * - the background warm of an episode the user has not asked for:
 *   with no EventSource installed it is a plain `/api/play` POST
 *   marked `prefetch`. A play the user asked for carries no
 *   `prefetch`: this handler answers it too, so it cannot slip past
 *   to the real port, but records it as undescribed, which fails the
 *   scenario that sent it.
 *
 * They answer on `API_BASE`, which every lane falls back to while no
 * scenario installs `window.aniGui.lanes`. A scenario that installs
 * lanes answers its own routes on them; one that also drops its fake
 * EventSource sends its warms on the resolve lane, where these do not
 * reach, and they fail it as undescribed.
 */
const absentBackend = () => HttpResponse.error();
const incidental = [
	http.get(`${API_BASE}/api/download/default-dir`, absentBackend),
	http.get(`${API_BASE}/api/history/by-kitsu/:id`, absentBackend),
	http.get(`${API_BASE}/api/history`, absentBackend),
	http.post(`${API_BASE}/api/history/by-kitsu`, absentBackend),
	http.post(`${API_BASE}/api/watch-order/:id/show`, absentBackend),
	http.post(`${API_BASE}/api/watch-order/:id/up-next`, absentBackend),
	http.post(`${API_BASE}/api/watch-order/:id/handoff`, absentBackend),
	http.post(`${API_BASE}/api/watch-order/rail`, absentBackend),
	http.get(`${API_BASE}/api/kitsu/franchise/:id/first-hop`, absentBackend),
	http.post(`${API_BASE}/api/kitsu/search`, absentBackend),
	http.post(`${API_BASE}/api/history/guess/ruled-out`, absentBackend),
	http.post(`${API_BASE}/api/availability/batch`, absentBackend),
	http.post(`${API_BASE}/api/availability/warm`, absentBackend),
	http.post(`${API_BASE}/api/availability/seed`, absentBackend),
	http.post(`${API_BASE}/api/continue/warm`, absentBackend),
	http.post(`${API_BASE}/api/account/list/:provider`, absentBackend),
	http.get(`${API_BASE}/api/external-player/standard`, absentBackend),
	http.get(`${API_BASE}/api/onboarding`, absentBackend),
	http.get(`${API_BASE}/api/onboarding/debug`, absentBackend),
	http.get(`${API_BASE}/api/flags/overrides`, () => new HttpResponse(null, { status: 404 })),
	http.get(`${API_BASE}/api/play/source`, () => new HttpResponse(null, { status: 404 })),
	http.post(`${API_BASE}/api/play`, async ({ request, requestId }) => {
		const body = (await request
			.clone()
			.json()
			.catch(() => null)) as { prefetch?: boolean } | null;
		if (body?.prefetch !== true) undescribedRequest(request, requestId);
		return absentBackend();
	})
];

/**
 * The change-show flow's rules, which the backend answers from what the
 * renderer sends (`commands/card_line.rs`, `link_verdict.rs`,
 * `link_candidates.rs`), answered as it does (`frontend/src/test/link-rules-fake.ts`):
 * Home asks for its cards' lines whatever the scenario, and a surface
 * opened from a Continue card asks whether to ask about its line. The
 * picker's candidates run their searches against the scenario's own
 * search route, as the backend's run against Kitsu. A scenario that
 * cares about one installs its own handler, which takes precedence.
 */
const linkRules = [
	http.post(`${API_BASE}/api/history/card-lines`, async ({ request }) => {
		const body = (await request.json()) as { rows: CardLineRow[] };
		return HttpResponse.json<Record<string, CardLine>>(cardLines(body.rows));
	}),
	http.post(`${API_BASE}/api/history/link-verdict`, async ({ request }) =>
		HttpResponse.json<LinkVerdict>(verdict((await request.json()) as VerdictRequest))
	),
	http.post(`${API_BASE}/api/history/link-candidates`, async ({ request }) => {
		const search = async (query: string): Promise<KitsuAnimeRef[]> => {
			const res = await fetch(`${API_BASE}/api/kitsu/search`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ query }),
				signal: request.signal
			});
			if (!res.ok) throw new Error(`search answered ${res.status}`);
			return (await res.json()) as KitsuAnimeRef[];
		};
		try {
			return HttpResponse.json<LinkCandidate[]>(
				await candidates((await request.json()) as CandidatesRequest, search)
			);
		} catch {
			return errorAnswer(502, { kind: 'upstream', key: 'error.upstream' });
		}
	})
];

/**
 * Where a viewer goes from where they stand, and what is known of the
 * other audio, which the backend answers from what a page sends
 * (`offer/steps.rs`), answered as it does
 * (`frontend/src/test/steps-fake.ts`). The other audio is read from
 * the scenario's own batch route, as the backend reads it from what
 * the check kept: a scenario with no batch answer knows nothing of
 * it. A scenario that cares about either installs its own handler,
 * which takes precedence.
 */
const stepsRules = [
	http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
		const body = (await request.json()) as StepsAsks;
		return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
	}),
	http.post(`${API_BASE}/api/availability/other-audio`, async ({ request }) => {
		const ask = (await request.json()) as OtherAudioAsk;
		const res = await fetch(`${API_BASE}/api/availability/batch`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(otherAudioBatch(ask)),
			signal: request.signal
		}).catch(() => null);
		const kept = res?.ok ? ((await res.json()) as AvailabilityBatchResponse) : null;
		return HttpResponse.json<OtherAudio>(
			kept ? fakeOtherAudio(ask, kept) : { show: null, episode: null }
		);
	})
];

/**
 * The home hero's pick, which the backend makes from what Home sends
 * (backend/src/hero), answered as it does with no flags file: the
 * airing preference off (`frontend/src/test/hero-pick-fake.ts`). The
 * Debug page's read of the last walk answers that none was made. A
 * scenario about either installs its own (`./hero-backend.ts`).
 */
const heroRules = [
	http.post(`${API_BASE}/api/home/hero`, async ({ request }) =>
		HttpResponse.json<HeroPick>(heroPick(((await request.json()) as HeroPickBody).shows, false))
	),
	http.get(`${API_BASE}/api/home/hero/walk`, () =>
		HttpResponse.json<HeroWalkView>({
			flag: { name: 'hero_airing_first', on: false, origin: 'defaults' },
			walk: null
		})
	)
];

/**
 * Last of all, behind every handler a scenario installs (`server.use`
 * puts those first): anything still unanswered here — no handler
 * matched it, or every one that did returned nothing, which in MSW
 * falls through to the next — is undescribed, and fails as a network
 * error rather than reaching the network.
 */
const undescribedAnswer = http.all('*', ({ request, requestId }) => {
	undescribedRequest(request, requestId);
	return HttpResponse.error();
});

/** Started with only the defaults above — each scenario installs its own. */
// Every mounted play page asks the proxy for its session's sidecar
// tracks; by default there are none. A test that wants tracks
// overrides this per session.
export const server = setupServer(
	http.get(`${API_BASE}/s/:session/subtitles`, () => HttpResponse.json<SessionSubtitle[]>([])),
	...incidental,
	...linkRules,
	...stepsRules,
	...heroRules,
	undescribedAnswer
);

// What the HTTP boundary saw that no scenario accounts for, and the
// scenario it belongs to.
//
// MSW's own `error` strategy only fails a request no handler answers,
// and the page under test catches that, so on its own such a request
// goes unnoticed while the scenario passes. A request a page sends
// after its scenario ended — a queued warm, a timer — is worse: it is
// answered by whatever handlers the next scenario installed, or
// reaches the real port once the server has closed.
//
// So every request is attributed to the scenario that caused it. Each
// scenario runs inside an AsyncLocalStorage context, which every
// timer, promise and fetch it starts inherits, however late they run,
// and every DOM event listener it adds is bound to: a request sent
// from those carries its scenario across the boundary into the next
// one. A scenario's own teardown fails it, all at once, on:
//
// - a request of its own that no handler answered — one that reached
//   the final catch-all — or one whose handler threw;
// - a request of its own still unanswered once its page unmounted,
//   unless the page aborted it — answered late or never, it outlives
//   the page, and nothing waits for it;
// - a request of its own sent in the turn after its page unmounted.
//
// Nothing of a scenario's is left for another to fail on. A request
// it sends after its teardown, and one sent outside any scenario, fail
// the file at its end instead, naming the scenario that sent it; a
// request its teardown already charged it for is charged nothing more,
// however it ends.
//
// What it cannot see, or gets wrong:
//
// - a late request after the last scenario of a file, later than the
//   file's grace below, once the server has closed;
// - work whose async context was not created in a scenario's body or
//   its `beforeEach`/`afterEach`: a timer started at import, or a
//   request sent from `beforeAll`/`afterAll`, counts as sent outside
//   any scenario, even when a handler answers it;
// - a callback a page leaves registered anywhere but as a function
//   passed to `addEventListener` — an event handler property such as
//   `onclick`, a listener object, a MutationObserver, a store
//   subscription, a callback queue — that a later scenario triggers:
//   it runs in the context of whatever triggers it, and its request
//   is taken for that scenario's;
// - a handler that sends a request on with MSW's `passthrough()`.
//   One the network answers raises `response:bypass` and fails its
//   scenario; one the network refuses — the tier's port never listens
//   — raises nothing that tells it from a mocked answer. The lint
//   config bans importing `passthrough` and `bypass` in this tier
//   instead;
// - a WebSocket, which raises no request events at all (the app opens
//   none);
// - an EventSource a scenario replaces with a fake of its own, as many
//   play, warm and download scenarios do: the fake sends nothing, so
//   a stream it opens is never on the wire, and nothing here checks
//   that the scenario answers or closes it.

interface Scenario {
	name: string;
	/** The scenario's teardown has unmounted its page. */
	ended: boolean;
	/** Its teardown has reported what it found: anything later of its
	 *  own is named at the file's end instead. */
	reported: boolean;
}

interface InFlight {
	request: Request;
	sender: Scenario | undefined;
	/** Sent outside any scenario or after its own ended, and named for
	 *  that already. */
	late: boolean;
	/** Accounted for: charged as undescribed, or still in flight when
	 *  its sender's teardown swept what it left — charged for that, or
	 *  aborted by its page. Nothing it does later is charged again. */
	settled: boolean;
}

const owner = new AsyncLocalStorage<Scenario>();
const PLAY_PATH = new URL(`${API_BASE}/api/play`).pathname;
/** A play request: `/api/play` on any lane, whose bases are origins. */
const isPlay = (request: Request) =>
	request.method === 'POST' && new URL(request.url).pathname === PLAY_PATH;
/** The in-flight record of each play that has ended, kept for its
 *  answer to be checked ({@link inFlight} forgets it at `request:end`).
 *  A play answered with a network error or sent on to the network
 *  raises no `response:mocked`, and its record stays for the file. */
const endedPlays = new Map<string, InFlight>();
/** Every request MSW has seen start, by request id, until it ends. One
 *  that never ends — nothing answered it, or its handler threw, which
 *  MSW ends with no `request:end` — stays, settled, for the file. */
const inFlight = new Map<string, InFlight>();
/** What each scenario is failed on by its own teardown. */
const failures = new Map<Scenario, string[]>();
/** What no scenario's teardown could report — a request sent outside
 *  any, or after its sender's teardown had reported — named at the
 *  file's end, so it fails no scenario that did not send it. */
const strays: string[] = [];

/** How long the file's teardown waits for a late request before MSW
 *  stops intercepting. A request later than this is not caught; it
 *  would reach the closed port. */
const LATE_REQUEST_GRACE_MS = 100;

const label = (request: Request) => `${request.method} ${request.url}`;

/** Charges `line` to `sender`: to its teardown while that is still to
 *  report, otherwise to the file's end, naming the sender. */
function charge(sender: Scenario | undefined, line: string) {
	if (sender === undefined) strays.push(`${line}, outside any scenario`);
	else if (sender.reported) strays.push(`${line}, for "${sender.name}" after its teardown`);
	else failures.set(sender, [...(failures.get(sender) ?? []), line]);
}

function undescribedRequest(request: Request, requestId: string, why = 'no handler answered') {
	const entry = inFlight.get(requestId);
	// Accounted for already: named when it was sent, or settled.
	if (entry?.late || entry?.settled) return;
	if (entry) entry.settled = true;
	const sender = entry ? entry.sender : owner.getStore();
	charge(sender, `${label(request)} — ${why}`);
}

server.events.on('request:start', ({ request, requestId }) => {
	const sender = owner.getStore();
	const late = sender === undefined || sender.ended;
	inFlight.set(requestId, { request, sender, late, settled: false });
	if (sender === undefined) strays.push(`${label(request)} — sent outside any scenario`);
	else if (sender.reported)
		strays.push(`${label(request)} — sent after "${sender.name}" had unmounted its page`);
	else if (late) charge(sender, `${label(request)} — sent after its page unmounted`);
});
// `passthrough()` sends the request on to the network.
server.events.on('response:bypass', ({ request, requestId }) =>
	undescribedRequest(request, requestId)
);
// A handler that throws answers with a 500, which reads as the
// backend's own; it is the scenario's error, not the backend's.
server.events.on('unhandledException', ({ request, requestId }) =>
	undescribedRequest(request, requestId, 'its handler threw')
);
server.events.on('request:end', ({ requestId }) => {
	const entry = inFlight.get(requestId);
	// MSW raises `response:mocked` after `request:end`: what a play's
	// answer is checked against is kept for it.
	if (entry && isPlay(entry.request)) endedPlays.set(requestId, entry);
	inFlight.delete(requestId);
});

/**
 * A play the viewer asked for — a POST `/api/play` with no `prefetch`
 * — that a scenario answers with success must be answered with a
 * session, as `CreateSessionResponse` declares it (./session-contract):
 * the page reads `session_id`, `media_url` and `media_kind` off it and
 * opens the player there, and reads whatever else it carries. An
 * empty 204, an older shape, or a kind api.ts does not list passes for
 * one only because nothing reads the player it opened, and a handler
 * that answers every play that way also answers a stray one, which the
 * guard would otherwise catch. A failure status is a scenario's own
 * description of a backend that failed, and passes.
 *
 * The answer's body is read after MSW has answered, so the check
 * outlives the event: each is kept with its sender, whose teardown
 * waits for it before it reports, so an answer whose body is still
 * arriving as its scenario ends fails that scenario.
 *
 * What this does not see: a handler that answers every play with a
 * real session still answers a stray one, and a play landed through a
 * fake EventSource never crosses this boundary.
 */
server.events.on('response:mocked', ({ request, requestId, response }) => {
	if (!isPlay(request)) return;
	// Read whichever holds it, so the order of MSW's events does not
	// decide what the guard knows.
	const entry = inFlight.get(requestId) ?? endedPlays.get(requestId);
	endedPlays.delete(requestId);
	// Accounted for already — sent late, or charged at its sender's
	// teardown — is charged nothing more, however it is answered.
	if (!response.ok || entry?.late || entry?.settled) return;
	const sender = entry ? entry.sender : owner.getStore();
	const mark = { abandoned: false };
	const check = (async () => {
		try {
			await checkAnswer();
		} catch {
			// A read that throws, of either body, is charged as no session.
			if (!mark.abandoned) charge(sender, `${label(request)} — a play answered with no session`);
		}
	})();
	async function checkAnswer() {
		const asked = (await request
			.clone()
			.json()
			.catch(() => null)) as { prefetch?: boolean } | null;
		if (asked?.prefetch === true) return;
		const answer: unknown = await response
			.clone()
			.json()
			.catch(() => null);
		// One its teardown stopped waiting for was charged for that.
		if (mark.abandoned) return;
		if (!isSession(answer)) charge(sender, `${label(request)} — a play answered with no session`);
	}
	const checks = answerChecks.get(sender) ?? new Set<Promise<void>>();
	answerChecks.set(sender, checks);
	checks.add(check);
	marks.set(check, mark);
	void check.finally(() => checks.delete(check));
});

/** Each check's mark: set once its teardown stopped waiting for it,
 *  after which nothing it finds is charged. */
const marks = new WeakMap<Promise<void>, { abandoned: boolean }>();

/** The answer checks still reading a body, by the scenario whose play
 *  they check. */
const answerChecks = new Map<Scenario | undefined, Set<Promise<void>>>();
/** How long a teardown waits for its answer checks. One still reading
 *  then is charged for that, whether or not its body finishes later. */
const ANSWER_CHECK_GRACE_MS = 1000;

/** Waits for `sender`'s answer checks, and charges the sender once if
 *  any outlives the grace. Checks never reject. */
async function settleAnswerChecks(sender: Scenario | undefined) {
	const checks = answerChecks.get(sender);
	if (!checks) return;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timedOut = new Promise<'timeout'>((r) => {
		timer = setTimeout(() => r('timeout'), ANSWER_CHECK_GRACE_MS);
	});
	// Until none is left. A check can still join while this waits only
	// for a play whose `request:end` came before the sweep and whose
	// `response:mocked`, a microtask behind it, has not yet: the sweep
	// settles every play still in flight.
	let outcome: 'done' | 'timeout' = 'done';
	while (checks.size > 0 && outcome === 'done') {
		outcome = await Promise.race([Promise.all(checks).then(() => 'done' as const), timedOut]);
	}
	clearTimeout(timer);
	if (outcome === 'timeout') {
		for (const check of checks) {
			const mark = marks.get(check);
			if (mark) mark.abandoned = true;
		}
		charge(sender, `a play's answer still being read ${ANSWER_CHECK_GRACE_MS} ms after teardown`);
	}
	answerChecks.delete(sender);
}

/**
 * Charges `scenario` for each request it sent while it ran that is
 * still in flight, unless its page aborted it, and marks each so that
 * whatever it does later is charged to no one. Runs before the
 * teardown waits on anything, so a request answered during the wait
 * was still unanswered when the page went, and is charged for that.
 */
function sweepInFlight(scenario: Scenario) {
	for (const entry of inFlight.values()) {
		if (entry.sender !== scenario || entry.late || entry.settled) continue;
		entry.settled = true;
		if (!entry.request.signal.aborted) {
			charge(scenario, `${label(entry.request)} — still unanswered after its page unmounted`);
		}
	}
}

/** Reports what `scenario` is failed on, and forgets it; what of its
 *  own comes later is named at the file's end. */
function closeAccount(scenario: Scenario): string[] {
	scenario.reported = true;
	const lines = failures.get(scenario) ?? [];
	failures.delete(scenario);
	return lines;
}

/**
 * Binds every DOM event listener to the scenario that last added it,
 * so a listener a page leaves behind, fired by a later scenario, still
 * sends as the page's own.
 *
 * Each function gets one wrapper per target, type and phase, which the
 * DOM sees in its place and which runs the function in the scenario
 * recorded for it. An add records the adding scenario (none, outside
 * one) and hands the DOM the same wrapper: the DOM ignores it if it is
 * still registered — keeping its place and its first options, as it
 * would for the function itself — and takes it back if a `once` fired
 * or a `signal` aborted. A remove finds the wrapper and forgets it.
 *
 * Only function listeners; a listener object's `handleEvent` keeps
 * the context of whatever fires it. Patched where listeners land: the
 * EventTarget every happy-dom node inherits from, and the window,
 * whose global carries its own `addEventListener` under vitest.
 */
function bindListenersToTheirScenario() {
	interface Registered {
		wrapper: EventListener;
		scenario: Scenario | undefined;
	}
	const registered = new WeakMap<object, Map<string, Map<unknown, Registered>>>();
	const slot = (target: object, type: string, options?: boolean | EventListenerOptions) => {
		const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
		let byKey = registered.get(target);
		if (!byKey) {
			byKey = new Map();
			registered.set(target, byKey);
		}
		const key = `${type}|${capture}`;
		let byListener = byKey.get(key);
		if (!byListener) {
			byListener = new Map();
			byKey.set(key, byListener);
		}
		return byListener;
	};
	const patch = (target: {
		addEventListener: EventTarget['addEventListener'];
		removeEventListener: EventTarget['removeEventListener'];
	}) => {
		const add = target.addEventListener;
		const remove = target.removeEventListener;
		target.addEventListener = function (this: EventTarget | undefined, type, listener, options) {
			// A bare `addEventListener(...)` is the window's.
			const self = this ?? (globalThis as unknown as EventTarget);
			if (typeof listener !== 'function') return add.call(self, type, listener, options);
			const listeners = slot(self, type, options);
			let reg = listeners.get(listener);
			if (!reg) {
				const entry: Registered = {
					scenario: undefined,
					wrapper(this: unknown, ...args: [Event]) {
						return owner.run(entry.scenario as Scenario, () => listener.apply(this, args));
					}
				};
				reg = entry;
				listeners.set(listener, reg);
			}
			reg.scenario = owner.getStore();
			return add.call(self, type, reg.wrapper, options);
		};
		target.removeEventListener = function (this: EventTarget | undefined, type, listener, options) {
			const self = this ?? (globalThis as unknown as EventTarget);
			const listeners = slot(self, type, options);
			const reg = listeners.get(listener);
			if (reg) {
				listeners.delete(listener);
				return remove.call(self, type, reg.wrapper, options);
			}
			return remove.call(self, type, listener, options);
		};
	};
	patch(Object.getPrototypeOf(window.Node.prototype));
	patch(window);
}
bindListenersToTheirScenario();

function failOn(seen: string[], what: string) {
	if (seen.length === 0) return;
	throw new Error(`${what}:\n${seen.join('\n')}`);
}

beforeAll(() => {
	// `error` rather than `warn`: an unhandled request means the
	// scenario is reaching a surface it did not describe, and a
	// silently-empty response would show up later as an unexplained
	// assertion failure somewhere else entirely.
	server.listen({ onUnhandledRequest: 'error' });
});

// A page mounts after the layout's hydrate has read the saved sign-ins,
// which no page-level mount runs: scenarios seed the store the way the
// hydrate would, and this is the part of that every scenario shares. A
// scenario about the launch's own reads clears it.
beforeEach(() => {
	accountStore.readsSettled = true;
});

// The guessed plays the app notes for its run ($lib/history/guess-plays)
// are a scenario's own: one left by an earlier scenario would make a
// guessed surface ask where this one expects nothing.
beforeEach(() => __resetGuessPlaysForTests());

// What Home keeps between its visits for the run ($lib/history/look-book
// `sessionLooks`, $lib/history/airing-answers) is a scenario's own: a
// card remembered, or a schedule read, by an earlier scenario would draw
// this one's card at once where it expects it to wait.
beforeEach(() => {
	sessionLooks.clear();
	sessionAnswers.clear();
	sessionFloors.clear();
	sessionPages.clear();
	sessionVisitFloors.clear();
});

// The launch's word on the video site ($lib/history/site-wait.svelte
// `launchSite`) is a scenario's own: a site an earlier scenario found
// down would draw this one's cards without a number at once. Imported
// here, as each scenario starts, not with this file: this file is read
// before a test file's own mocks are in place, and loading site-wait
// then would load the real stall ($lib/history/site-stall) with it, past
// every mock of it.
beforeEach(async () => {
	const { __resetLaunchSiteForTests } = await import('../../src/lib/history/site-wait.svelte');
	__resetLaunchSiteForTests();
});

// The Settings pages' writes are one chain for the run
// ($lib/settings/write-chain): a write an earlier scenario left out
// would hold this one's first read of the settings.
beforeEach(() => __resetSettingsWritesForTests());
// What the window was told of them, and what pages held back, too: a
// wait an earlier scenario left told would keep this one's untold.
beforeEach(() => __resetPendingWritesForTests());

aroundEach(async (runScenario, context) => {
	await owner.run({ name: context.task.name, ended: false, reported: false }, runScenario);
});

// Registered before every scenario's own hooks, so this `afterEach`
// runs after them: the page has been unmounted by the time the
// scenario stops counting.
afterEach(async () => {
	const scenario = owner.getStore();
	if (scenario) scenario.ended = true;
	// One turn for what the unmount set off.
	await new Promise((r) => setTimeout(r, 0));
	// What is still in flight now was unanswered when the page went,
	// whatever answers it while the teardown waits below.
	if (scenario) sweepInFlight(scenario);
	// A play answered in time is checked in time, however long its body
	// takes to read.
	await settleAnswerChecks(scenario);
	server.resetHandlers();
	// Each scenario is a session of its own: the show page's memo of
	// watch-order answers does not carry into the next one.
	forgetAnswers();
	// Everything is collected before anything throws, so nothing of
	// this scenario's is left to fail another.
	if (scenario) failOn(closeAccount(scenario), 'requests this scenario did not account for');
});

afterAll(async () => {
	await new Promise((r) => setTimeout(r, LATE_REQUEST_GRACE_MS));
	// What is still being read of answers no teardown waited for — a
	// play sent outside any scenario, or answered after its sender's.
	// Until the map is empty, should a check join under a new key.
	while (answerChecks.size > 0) {
		const [sender] = answerChecks.keys();
		await settleAnswerChecks(sender);
	}
	try {
		failOn(strays.splice(0), 'requests no running scenario sent');
	} finally {
		server.close();
	}
});

beforeAll(() => {
	// `api.ts` prefers `window.aniGui.apiBase` and caches it on first
	// read, so this has to exist before any module reads it.
	Object.defineProperty(window, 'aniGui', {
		configurable: true,
		writable: true,
		value: {
			apiBase: API_BASE,
			platform: 'linux'
		}
	});
});
