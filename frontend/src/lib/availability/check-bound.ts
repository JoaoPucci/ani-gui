/**
 * How long a page waits for a show's availability check, from the
 * moment its request is sent, before it says it could not check. A
 * Continue card counts it from earlier, from when it begins to wait:
 * its check can sit queued behind other cards' checks, and a card left
 * grey because the checks ahead of it never answer would otherwise
 * wait for good ($lib/history/checked-rows.svelte).
 *
 * With the video sources switch off, the backend bounds each walk of
 * the providers behind a check at a minute (`RESOLVE_DEADLINE`,
 * backend/src/commands/play_native_resolve.rs) and answers once that
 * passes. The backend publishes that minute, and the wait for the flags
 * below, in its wire contract, and ./check-bound.test.ts holds this
 * bound to them. That minute starts later than this bound does: once the
 * request reaches the backend, which may first wait up to three seconds
 * for the launch's flags (`SETTLE_LIMIT`, backend/src/flags/store.rs),
 * and the backend's own test lets its answer land a second past the
 * deadline. Ten seconds past the deadline cover those and the trip
 * back, so a check the backend answers with the timeout of the walk it
 * joined lands first, and is drawn as the failed check it is.
 *
 * A check can still outlast this bound and be answered. With the switch
 * off, a walk displaced by another caller's (a click on the same card)
 * is joined again, with a minute of its own. With it on, a play has the
 * same minute, but a check does not: a card's check asks the sources one
 * after another, each waiting its turn behind its site's pacer, which
 * cuts no request for waiting. Past this bound the show page says it
 * could not check, which is true by then, and names the episode once the
 * check lands, having named none before; a Continue card whose episode
 * turns on the count is drawn without a number ("Next episode") and
 * stays so ($lib/history/card-gate), and Home stops waiting on a site
 * found down well before it ($lib/history/site-wait.svelte). The check
 * again a click on a held Continue card or on an
 * episode past the count makes, and the count a Continue click looks up
 * ($lib/history/resume-asks), are given up here instead, their requests
 * ended ($lib/availability/check-in-time).
 */
export const CHECK_BOUND_MS = 60_000 + 10_000;
