/**
 * A one-shot flow a page starts without holding its promise. Not yet
 * settled on a throw.
 */
export async function settleOnThrow(
	what: string,
	run: () => unknown,
	settle: (thrown: unknown) => void = () => {}
): Promise<void> {
	void what;
	void settle;
	await run();
}
