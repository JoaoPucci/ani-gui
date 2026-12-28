// A listed extra's tag read as an episode number, as the backend reads
// it (offer/resume_number.rs `named_episode`): the decimal numeral left
// once Unicode's space is trimmed from either end. Where JavaScript's
// `Number` reads a tag otherwise, the backend's reading is the decided
// one: `0x10`, `0b1`, `0o7` and a number in a byte-order mark name no
// episode, and a number beside U+0085, a line break, names that
// number. The shared vectors (tests/fixtures/tag-numbers/vectors.json)
// hold both sides to the same answers.

import fc from 'fast-check';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseEpisodeNumber, tagEpisode } from './episode-number';

interface Vector {
	tag: string;
	episode: number | null;
	why: string;
}

const vectors: Vector[] = JSON.parse(
	readFileSync(
		path.resolve(
			path.dirname(fileURLToPath(import.meta.url)),
			'../../../../tests/fixtures/tag-numbers/vectors.json'
		),
		'utf8'
	)
);

/** Unicode's White_Space, which Rust's `str::trim` takes from a tag. */
const UNICODE_SPACE = [
	'\t',
	'\n',
	'\v',
	'\f',
	'\r',
	' ',
	'\u0085',
	'\u00a0',
	'\u1680',
	...Array.from({ length: 11 }, (_, i) => String.fromCharCode(0x2000 + i)),
	'\u2028',
	'\u2029',
	'\u202f',
	'\u205f',
	'\u3000'
];

const space = fc.array(fc.constantFrom(...UNICODE_SPACE), { maxLength: 3 }).map((s) => s.join(''));

/** The spellings `Number` reads otherwise than the backend. */
const readOtherwise = vectors.filter((v) => v.why.startsWith('read otherwise by Number'));

describe('tagEpisode', () => {
	it('has the shared vectors, the spellings Number reads otherwise among them', () => {
		expect(vectors.length).toBeGreaterThanOrEqual(40);
		expect(readOtherwise.map((v) => v.tag)).toEqual([
			'0x10',
			'0X10',
			'0b1',
			'0B1',
			'0o7',
			'0O7',
			'\ufeff7.5',
			'7.5\ufeff',
			'\u00857.5',
			'7.5\u0085'
		]);
	});

	it.each(vectors.map((v) => [JSON.stringify(v.tag), v] as const))(
		'reads %s as the backend does',
		(_, v) => {
			expect(tagEpisode(v.tag)).toBe(v.episode);
		}
	);

	it("reads every vector as the backend does, in any of Unicode's space", () => {
		// The backend's half is the same property over the same vectors
		// (offer/resume_prop_test.rs).
		fc.assert(
			fc.property(fc.constantFrom(...vectors), space, space, (v, before, after) => {
				expect(tagEpisode(`${before}${v.tag}${after}`)).toBe(v.episode);
			})
		);
	});

	it("reads a decimal numeral as its number past zero, in any of Unicode's space", () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 0, max: 9999 }),
				fc.option(fc.integer({ min: 0, max: 99 }), { nil: undefined }),
				space,
				space,
				(whole, fraction, before, after) => {
					const written = fraction === undefined ? String(whole) : `${whole}.${fraction}`;
					const n = Number(written);
					expect(tagEpisode(`${before}${written}${after}`)).toBe(n > 0 ? n : null);
				}
			)
		);
	});

	it('reads no 0x, 0b or 0o form, and no number beside a byte-order mark', () => {
		fc.assert(
			fc.property(
				fc.constantFrom('0x', '0X', '0b', '0B', '0o', '0O'),
				fc.integer({ min: 1, max: 7 }),
				(prefix, digit) => {
					expect(tagEpisode(`${prefix}${digit}`)).toBeNull();
				}
			)
		);
		fc.assert(
			fc.property(fc.integer({ min: 1, max: 9999 }), fc.boolean(), (n, first) => {
				expect(tagEpisode(first ? `\ufeff${n}` : `${n}\ufeff`)).toBeNull();
			})
		);
	});
});

describe('parseEpisodeNumber', () => {
	it("reads a play's episode as a tag is read, up to the safe integers", () => {
		expect(parseEpisodeNumber('0x10')).toBeNull();
		expect(parseEpisodeNumber('\ufeff7')).toBeNull();
		expect(parseEpisodeNumber('7\u0085')).toBe(7);
		expect(parseEpisodeNumber('7.5')).toBe(7.5);
	});
});
