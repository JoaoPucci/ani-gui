/**
 * Diagnostics' "Streaming sources" section. Stub.
 */

import type { SourceDiagnostics, SourcesDiagnostics, TrustRow, Unasked } from '$lib/api';
import type { SelfCheckHit } from '$lib/api';

export type Line = [string, number];
export type DiagnosticsState =
	| { kind: 'loading' }
	| { kind: 'failed' }
	| { kind: 'ready'; told: SourcesDiagnostics };

export function checkLabel(check: string): string {
	return check;
}
export function trustState(row: SourceDiagnostics, trust: TrustRow, readable: boolean): string {
	void [row, trust, readable];
	return '';
}
export function gateText(trust: TrustRow): string {
	void trust;
	return '';
}
export function daysLeftText(trust: TrustRow): string {
	void trust;
	return '';
}
export function dubLines(row: SourceDiagnostics): Line[] {
	void row;
	return [];
}
export function lengthLines(row: SourceDiagnostics): Line[] {
	void row;
	return [];
}
export function cardLines(row: SourceDiagnostics): Line[] {
	void row;
	return [];
}
export function dayOf(secs: number): string {
	void secs;
	return '';
}
export function hitText(hit: SelfCheckHit): string {
	void hit;
	return '';
}
export function selfCheckLines(row: SourceDiagnostics, readable: boolean, total: number): string[] {
	void [row, readable, total];
	return [];
}
export function whyText(unasked: Unasked): string {
	void unasked;
	return '';
}
export async function readDiagnostics(
	read: () => Promise<SourcesDiagnostics>
): Promise<DiagnosticsState> {
	void read;
	return { kind: 'loading' };
}
