import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { stepWords } from './words';

/** The backend's registry, read as the arch check reads it. */
interface Decl {
	id: string;
	places: string[];
}
const REGISTRY: Decl[] = JSON.parse(
	readFileSync(resolve(__dirname, '../../../../backend/src/onboarding/tips.json'), 'utf8')
);

describe('stepWords', () => {
	it('has a title and a body for every step of every declared tip', () => {
		for (const tip of REGISTRY) {
			tip.places.forEach((_, i) => {
				const words = stepWords(tip.id, i + 1);
				expect(words, `${tip.id} step ${i + 1}`).not.toBeNull();
				expect(words!.title().length).toBeGreaterThan(0);
				expect(words!.body().length).toBeGreaterThan(0);
			});
		}
	});

	it('has none past a tip’s last step, or for an id no tip has', () => {
		for (const tip of REGISTRY) expect(stepWords(tip.id, tip.places.length + 1)).toBeNull();
		expect(stepWords('no-such-tip', 1)).toBeNull();
	});
});

/** Each locale's words for "in the order to watch". */
const WATCH_ORDER: Record<string, string[]> = {
	en: ['order to watch', 'watch order', 'in order'],
	'pt-BR': ['ordem para assistir', 'em ordem'],
	'es-419': ['orden para ver', 'en orden'],
	ru: ['порядке просмотра']
};
/** Steps whose place holds more than a watch order: the franchise page
 *  (its films, side stories and recaps are strips beside the order), or
 *  the main story or its first row (which can open on a loop or a
 *  choice of ways). */
const NOT_ALL_IN_ORDER = [
	'franchise_entry_1_body',
	'franchise_tour_1_body',
	'franchise_tour_3_body',
	'franchise_page_1_body',
	'franchise_page_3_body'
];

describe('the franchise steps’ words', () => {
	it('do not say a place is all in watch order when it is not', () => {
		for (const [locale, phrases] of Object.entries(WATCH_ORDER)) {
			const words: Record<string, string> = JSON.parse(
				readFileSync(resolve(__dirname, `../../../messages/${locale}/onboarding.json`), 'utf8')
			);
			for (const key of NOT_ALL_IN_ORDER) {
				expect(words[key], `${locale} ${key}`).toBeDefined();
				for (const phrase of phrases)
					expect(words[key].toLowerCase(), `${locale} ${key}`).not.toContain(phrase);
			}
		}
	});
});
