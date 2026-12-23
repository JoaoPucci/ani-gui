/**
 * What a Continue click asks with, decided from what it was given.
 */

/** The clicked show's own Sub or Dub, undefined when it has none
 *  (`modeFor` gives the default back) or none can be asked. */
export function ownAudioOf(
	modeFor: ((kitsuId: string, fallback: 'sub' | 'dub') => 'sub' | 'dub') | undefined,
	kitsuId: string
): 'sub' | 'dub' | undefined {
	if (!modeFor) return undefined;
	// A show with an audio of its own plays it whatever the default is.
	const withSub = modeFor(kitsuId, 'sub');
	return withSub === modeFor(kitsuId, 'dub') ? withSub : undefined;
}
