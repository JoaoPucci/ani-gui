import type { Steps, StepsAsk } from './steps';

/** Not yet: answers nothing. */
export class StepsBook {
	#ask: (asks: StepsAsk[]) => Promise<Steps[]>;

	constructor(ask: (asks: StepsAsk[]) => Promise<Steps[]>) {
		this.#ask = ask;
	}

	update(asks: Record<string, StepsAsk>): void {
		void asks;
		void this.#ask;
	}

	of(id: string): Steps | undefined {
		void id;
		return undefined;
	}

	now(id: string): Steps | undefined {
		void id;
		return undefined;
	}

	settled(): Promise<void> {
		return Promise.resolve();
	}

	when(id: string): Promise<Steps | undefined> {
		void id;
		return Promise.resolve(undefined);
	}
}
