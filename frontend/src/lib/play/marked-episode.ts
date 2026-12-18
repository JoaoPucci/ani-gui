/**
 * The episode a play's watch is marked as (mark-watched): the number
 * the backend kept the play's resolution under, which the mark reads
 * the watch back by.
 */

/** The episode the mark names, for a play asked as `requested` whose
 *  session names the episode it plays as `tag`, read as `played`. */
export function markedEpisode(requested: string, tag: string | undefined, played: number): string {
	void requested;
	void tag;
	return String(played);
}
