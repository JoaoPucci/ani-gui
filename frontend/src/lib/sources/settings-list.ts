/**
 * The Settings page's "Streaming sources" list, shown with the video
 * sources' rollout switch on. Stub.
 */

import type { SourceRow, SourcesList } from '$lib/api';

export type Said =
	| { kind: 'reachable' | 'unreachable' | 'unchecked'; name: string; n: number }
	| { kind: 'locked'; n: number };

export interface SourcesView {
	state: 'loading' | 'failed' | 'ready';
	rows: SourceRow[];
	checking: string[];
	checkedAt: Record<string, number>;
	nudged: boolean;
	said: Said | null;
}

export type AwayNote = 'skipped' | 'alone';

export function joinNames(names: readonly string[]): string {
	void [names];
	return '';
}

export function sitesText(row: SourceRow): string {
	void [row];
	return '';
}

export function lineText(row: SourceRow): string | null {
	void [row];
	return null;
}

export function awayNote(rows: readonly SourceRow[], id: string): AwayNote | null {
	void [rows, id];
	return null;
}

export function stillServedBy(rows: readonly SourceRow[], row: SourceRow): string | null {
	void [rows, row];
	return null;
}

export function offAfter(off: readonly string[], id: string, on: boolean): string[] {
	void [off, id, on];
	return [...off];
}

export function clockOf(at: number, now: number, locale: string): string {
	void [at, now, locale];
	return '';
}

export interface SourcesDeps {
	read(): Promise<SourcesList>;
	check(id: string): Promise<SourcesList>;
	saveOff(off: string[]): Promise<void>;
	storedOff(): readonly string[] | null;
	now(): number;
	show(view: SourcesView): void;
	failed(error: unknown): void;
}

export function createSourcesControl(deps: SourcesDeps) {
	void [deps];
	return {
		load: async () => {},
		toggle: async (id: string) => {
			void id;
		},
		checkNow: async (id: string) => {
			void id;
		}
	};
}
