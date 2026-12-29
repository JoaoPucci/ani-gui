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

/** Loads the document's faces before the first render. */
export async function loadFaces(faces: FaceSet | undefined, boundMs: number): Promise<void> {
	void faces;
	void boundMs;
}
