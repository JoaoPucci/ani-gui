/**
 * How long a page waits for a show's availability check, from the
 * moment its request is sent, before it says it could not check.
 *
 * The backend bounds the provider walk behind every check at a minute
 * (`RESOLVE_DEADLINE`, backend/src/commands/play_native_resolve.rs) and
 * answers once that passes, so a check still out this long is one the
 * backend took and is not answering: it hangs. A slow or queued check
 * the backend can still answer is never given up on. Not consulted yet.
 */
export const CHECK_BOUND_MS = 60_000;
