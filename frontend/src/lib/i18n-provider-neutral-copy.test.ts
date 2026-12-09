// The catalogue copy names no provider. Playback resolves against
// the providers in order, so "not in the catalogue" is whichever of
// them answered, and a string naming one of them would be wrong the
// moment the other answers.
//
// Swept at the message-source layer, like the retired-CLI sweep
// beside this file: the per-locale sources are the whole surface,
// and a locale added later is swept without editing this file.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const MESSAGES = path.resolve(__dirname, '../../messages');
const LOCALES = fs
	.readdirSync(MESSAGES, { withFileTypes: true })
	.filter((e) => e.isDirectory())
	.map((e) => e.name)
	.sort();

// Read while the file is collected, not inside a test: a test's 5 s
// budget is wall time, and a cold read queued behind another build's
// disk writes can spend it before anything is checked.
const DETAIL = new Map<string, Record<string, string>>(
	LOCALES.map((locale) => [
		locale,
		JSON.parse(fs.readFileSync(path.join(MESSAGES, locale, 'detail.json'), 'utf8'))
	])
);

// The sources' names, as the backend's listing of trusts files them
// (its first field, the registry's own line aside), and the retired
// catalogue's. Read from the listing so this file names no source, and
// a source added there is swept without editing it.
const LISTING = path.resolve(__dirname, '../../../backend/src/sources/trusts.tsv');
const NAMES = [
	'anidb',
	...new Set(
		fs
			.readFileSync(LISTING, 'utf8')
			.split('\n')
			.map((line) => line.split('\t')[0].trim())
			.filter((name) => name !== '' && name !== 'registry' && !name.startsWith('#'))
	)
];
const NAMED = new RegExp(NAMES.join('|'), 'i');

/** The detail-page keys that describe the streaming catalogue. */
const CATALOGUE_KEYS = [
	'ep_disabled_tooltip',
	'ep_not_listed',
	'ep_recheck_busy',
	'ep_recheck_idle',
	'ep_recheck_still_gated',
	'error_play_no_results',
	'unavailable_message'
];

describe('the catalogue copy names no provider', () => {
	it('the locale enumeration found the known locales', () => {
		expect(LOCALES).toEqual(expect.arrayContaining(['en', 'es-419', 'pt-BR', 'ru']));
	});

	it("read the sources' names from the listing", () => {
		expect(NAMES.length).toBeGreaterThan(1);
		expect(NAMES.every((name) => /^[a-z0-9-]+$/.test(name))).toBe(true);
	});

	for (const locale of LOCALES) {
		it(`${locale} catalogue strings name neither provider`, () => {
			const detail = DETAIL.get(locale)!;
			const offenders: string[] = [];
			for (const key of CATALOGUE_KEYS) {
				const value = detail[key];
				expect(value, `${locale}/detail.json lacks ${key}`).toBeTypeOf('string');
				if (NAMED.test(value)) offenders.push(key);
			}
			expect(offenders, `strings naming a provider: ${offenders.join(', ')}`).toEqual([]);
		});

		// The recheck asks the providers in order and stops at the first
		// answer, so a clean miss from the first is the whole check; a
		// busy line that says the providers, plural, are being asked
		// promises a sweep the walk does not make.
		it(`${locale} recheck busy line does not count the providers`, () => {
			expect(DETAIL.get(locale)!.ep_recheck_busy).not.toMatch(
				/provider|proveedor|provedor|провайдер/i
			);
		});
	}
});
