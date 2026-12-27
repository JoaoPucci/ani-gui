/**
 * How long a sent check of a Continue row may stay out before Home
 * counts the video site as stalled ($lib/history/site-wait.svelte).
 *
 * A check the backend answers from what it kept comes back in
 * milliseconds; one that asks the site takes as long as the site does.
 * Past this, cards are drawn without a number rather than wait on a
 * site that may never answer: a site merely slow costs the numbers on
 * the cards whose counts were not kept, for that launch.
 */
export const STALL_MS = 5000;
