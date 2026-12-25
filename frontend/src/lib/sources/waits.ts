/**
 * How long Settings' "Streaming sources" list waits for the backend
 * ($lib/sources/settings-list), where a press waits on the answer.
 */

import { READ_WAIT_MS } from '$lib/settings/write-chain';

/** How long one source's check has. The backend gives the site six
 *  seconds (`BUDGET`, backend/src/sources/registry/check.rs); ten past
 *  those cover the wait for the launch's flags and the trip back. */
export const SOURCE_CHECK_MS = 6_000 + 10_000;

/** How long a read of the rows has where a press waits behind it, as
 *  long as the page's own first read waits. */
export const ROWS_WAIT_MS = READ_WAIT_MS;
