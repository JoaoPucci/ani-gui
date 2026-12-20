/**
 * A one-shot flow a page starts without holding its promise (`void
 * flow()`): a click's play, a picker's opening. A throw in a step the
 * flow takes is nobody's to catch there, so it would reject unhandled
 * and skip whatever the flow does to let the page go: an overlay left
 * up, a busy flag left set.
 *
 * `settleOnThrow` runs the flow and, when it throws (before its first
 * await or after), hands the throw to `settle`, which puts the page
 * back. The throw, and anything `settle` throws in turn, are logged on
 * one console.error line under `what`, and the returned promise always
 * resolves.
 */
export async function settleOnThrow(
	what: string,
	run: () => unknown,
	settle: (thrown: unknown) => void = () => {}
): Promise<void> {
	try {
		await run();
	} catch (thrown) {
		const also: unknown[] = [];
		try {
			settle(thrown);
		} catch (again) {
			also.push(again);
		}
		console.error(`${what}:`, thrown, ...also);
	}
}
