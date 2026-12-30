/**
 * Loads the faces the app ships before the first render.
 *
 * A face declared with @font-face (tokens.css) loads only once text
 * asks for it, so the first layout would be the fallback's and the face
 * would swap in after: text reflowing under the reader, and whatever the
 * page measured in that first layout — the top bar's fold, a title's cut
 * tooltip, the account chip's — measured in a face no longer drawn,
 * since those hear a change of text or size, not a face landing. The
 * client hook calls this from SvelteKit's `init`, which the first render
 * waits for. The files are the app's own, read from the machine, so the
 * wait is a moment.
 *
 * Bounded: a face that fails, or never answers, does not keep the app
 * from starting. The page is then drawn in the chains the tokens name,
 * as it was before the faces shipped.
 */

/** A face the document declares (a `FontFace`), as far as loading it
 *  goes. */
export interface Face {
	readonly status: string;
	load(): Promise<unknown>;
}

/** The document's faces (`document.fonts`), as far as walking them goes. */
export interface FaceSet {
	forEach(fn: (face: Face) => void): void;
}

/** Starts every face in `faces` that has not loaded and resolves once
 *  each has loaded or failed, or once `boundMs` has passed, whichever is
 *  first. Never rejects. */
export async function loadFaces(faces: FaceSet | undefined, boundMs: number): Promise<void> {
	const pending: Promise<unknown>[] = [];
	faces?.forEach((face) => {
		if (face.status === 'loaded') return;
		pending.push(face.load().catch(() => undefined));
	});
	if (pending.length === 0) return;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const bound = new Promise<void>((resolve) => {
		timer = setTimeout(resolve, boundMs);
	});
	await Promise.race([Promise.all(pending), bound]);
	clearTimeout(timer);
}
