/**
 * How long a page waits for a show's availability check, from the
 * moment its request is sent, before it says it could not check.
 *
 * The backend bounds the provider walk behind every check at a minute
 * (`RESOLVE_DEADLINE`, backend/src/commands/play_native_resolve.rs) and
 * answers once that passes. That minute starts later than this bound
 * does: once the request reaches the backend, which may first wait up
 * to three seconds for the launch's flags (`SETTLE_LIMIT`,
 * backend/src/flags/store.rs), and the backend's own test lets its
 * answer land a second past the deadline. Ten seconds past the deadline
 * cover those and the trip back, so a check the backend answers with
 * its own timeout lands first and is drawn as the failed check it is.
 * A check still out past this bound is one the backend is not
 * answering.
 */
export const CHECK_BOUND_MS = 60_000 + 10_000;
