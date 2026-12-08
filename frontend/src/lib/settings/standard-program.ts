/**
 * Where the External player type's standard program is installed, as
 * Settings shows it under the field.
 *
 * The page calls the lookup once per type change
 * ([`createStandardLookup`]), which shows only the outcome for the type
 * last asked about: an answer that arrives after the type changed is
 * dropped, and so is a stale failure. A failure for the current type
 * shows no answer, and so does an answer that is not one the backend
 * gives. What
 * the hint then says, and the field's placeholder, follow from the
 * type and that answer ([`standardHint`], [`standardPlaceholder`]).
 * The component only passes the type in and renders the result.
 */

import type { ExternalPlayerKind, StandardProgram } from '$lib/api';
import { bareCommand } from './player-command';

/** The backend's answer for a type, as the page keeps it. */
export interface Found {
	kind: ExternalPlayerKind;
	path: string | null;
	supported: boolean;
}

/**
 * A lookup that asks `ask` for a type and calls `show` with its answer,
 * or `null` when asking failed, for the type last passed in only.
 * Custom has no standard program and is never asked about.
 */
export function createStandardLookup(
	ask: (kind: ExternalPlayerKind) => Promise<StandardProgram>,
	show: (found: Found | null) => void
): (kind: ExternalPlayerKind | null | undefined) => void {
	let latest: ExternalPlayerKind | null = null;
	return (kind) => {
		latest = kind ?? null;
		if (!kind || kind === 'custom') return;
		ask(kind).then(
			(answer) => {
				if (latest === kind) show(foundIn(kind, answer));
			},
			() => {
				if (latest === kind) show(null);
			}
		);
	};
}

/**
 * The page's copy of the backend's answer for `kind`, or `null` when
 * the answer is not one the backend gives: no object, or a path that is
 * neither text nor none. Such an answer says nothing about where the
 * program is, so it shows as a failure does.
 */
function foundIn(kind: ExternalPlayerKind, answer: unknown): Found | null {
	if (typeof answer !== 'object' || answer === null) return null;
	const { path, supported } = answer as Partial<StandardProgram>;
	if (path !== null && typeof path !== 'string') return null;
	return { kind, path, supported: supported !== false };
}

/** What the hint under the field says. */
export type StandardHint =
	| { variant: 'custom' }
	| { variant: 'unsupported' }
	| { variant: 'found'; path: string }
	| { variant: 'missing' }
	| { variant: 'unknown'; program: string };

/** The answer the page holds, if it is for `kind`. */
function answerFor(kind: ExternalPlayerKind, found: Found | null): Found | null {
	return found && found.kind === kind ? found : null;
}

/** The hint for `kind`, given the answer the page holds. */
export function standardHint(kind: ExternalPlayerKind, found: Found | null): StandardHint {
	const program = bareCommand(kind);
	if (program === null) return { variant: 'custom' };
	const answer = answerFor(kind, found);
	if (!answer) return { variant: 'unknown', program };
	if (!answer.supported) return { variant: 'unsupported' };
	return answer.path ? { variant: 'found', path: answer.path } : { variant: 'missing' };
}

/** The field's greyed placeholder for `kind`: the found path, else the
 *  program's name, and nothing for Custom. */
export function standardPlaceholder(kind: ExternalPlayerKind, found: Found | null): string {
	const answer = answerFor(kind, found);
	return (answer?.supported ? answer.path : null) ?? bareCommand(kind) ?? '';
}
