/**
 * The copy a show's play names, as a steps question carries it
 * (`version`): a page playing a copy other than the numbered one is
 * stepped as without the files and holes the sources keep
 * (`docs/sources.md`, "Where Continue and Next go across one"). Split
 * from the Continue builders for the per-file complexity bar.
 */

/** `{ version }` for the copy `versionOf` names for `kitsuId` in the
 *  audio `mode`, nothing when it names none or `versionOf` is not
 *  given. */
export function copyAsked(
	versionOf: ((kitsuId: string, mode: string | null) => string | null | undefined) | undefined,
	kitsuId: string,
	mode: string | null
): { version?: string } {
	const version = versionOf?.(kitsuId, mode) ?? null;
	return version === null ? {} : { version };
}
