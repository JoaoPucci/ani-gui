/**
 * Home's read of the watch history. Not built yet.
 */

export interface HistoryReadDeps<T> {
	read: () => Promise<T>;
	land: (found: T) => void;
	fail: (error: unknown) => void;
	broken: (error: unknown) => void;
	busy: (on: boolean) => void;
}

export function createHistoryRead<T>(deps: HistoryReadDeps<T>): () => Promise<void> {
	void deps;
	return () => Promise.resolve();
}
