/**
 * What the Debug page shows of the stream route: whether the direct
 * route's flag is on for this launch, the providers the launch asks
 * in order, and how often each answered since the flag was first on
 * (`GET /api/diagnostics/stream-route`, backend/src/direct_route). Read
 * once when the page opens; the page renders it read-only.
 */

import type { StreamRouteView } from '$lib/api';
import { m } from '$lib/paraglide/messages';

/** Where the page's read of the route stands. */
export type StreamRouteState =
	| { kind: 'loading' }
	| { kind: 'read'; view: StreamRouteView }
	| { kind: 'failed' };

/** Read the route; failed when the backend cannot answer. */
export async function readStreamRoute(
	read: () => Promise<StreamRouteView>
): Promise<StreamRouteState> {
	try {
		return { kind: 'read', view: await read() };
	} catch {
		return { kind: 'failed' };
	}
}

/** The line naming the order the providers are asked in. */
export function orderLine(view: StreamRouteView): string {
	return m.diagnostics_stream_route_order({ order: view.order.join(', ') });
}

/** The line counting who answered. */
export function countsLine(view: StreamRouteView): string {
	return m.diagnostics_stream_route_counts({
		direct: view.counts.direct,
		fallback: view.counts.fallback,
		unplaced: view.counts.unplaced
	});
}
