// A range download's label in the download bar and the downloads dock
// names the episode under way, then its place in the range and the
// range's size: episodes 4 to 6 read "Ep 4 (1 of 3)". It used to read
// "Ep 4 of 3", the episode's own number set against the range's size.
// The wording below was approved by the maintainer, in every locale.

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const ROOT = resolve(process.cwd(), 'messages');
const APPROVED: Record<string, string> = {
	en: 'Ep {episode} ({position} of {total})',
	'es-419': 'Ep {episode} ({position} de {total})',
	'pt-BR': 'Ep {episode} ({position} de {total})',
	ru: 'Эп. {episode} ({position} из {total})'
};

describe("a range download's progress label", () => {
	for (const [locale, text] of Object.entries(APPROVED)) {
		it(`reads the episode, its place and the range's size in ${locale}`, () => {
			const download = JSON.parse(readFileSync(join(ROOT, locale, 'download.json'), 'utf8'));
			expect(download.bar_ep_label_range_progress).toBe(text);
			expect(download.dock_ep_label_range_progress).toBe(text);
		});
	}
});
