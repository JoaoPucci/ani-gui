/**
 * What a held Continue card says to a screen reader ($lib/history/card-look
 * draws its text).
 */
import { m } from '$lib/paraglide/messages';
import type { CardText } from './card-look';

/** What a held card says to a screen reader: the show, and the episode
 *  it offers, or the episodes the video it plays holds. */
export function heldCardAria(text: CardText | null, fallbackTitle: string): string {
	if (!text || text.tag === null) {
		return m.home_card_held_aria({ title: text?.show ?? fallbackTitle });
	}
	return text.range !== null
		? m.home_card_held_episodes_aria({ title: text.show, range: text.range })
		: m.home_card_held_episode_aria({ title: text.show, episode: String(text.tag) });
}
