import { describe, expect, it } from 'vitest';

import type { Config } from '$lib/api';
import { saveField } from './field-writes';
import { changeInTurn, createWriteChain, type WriteHooks } from './write-chain';

describe('one setting saved from another page', () => {
	it('changes that field alone, over the settings as stored at its turn', async () => {
		const chain = createWriteChain();
		let stored = { mode: 'dub', auto_play_next: false, primary_account: 'mal' } as Config;
		const save = (change: (cfg: Config) => Config, hooks?: WriteHooks) =>
			changeInTurn(
				chain,
				async () => stored,
				change,
				async (next) => void (stored = next),
				hooks
			);
		await saveField('auto_play_next', true, save);
		expect(stored).toEqual({ mode: 'dub', auto_play_next: true, primary_account: 'mal' });
	});
});
