// A video's text tracks as a browser keeps them, for scenarios that
// mount the play page under happy-dom and read the modes the page sets.
//
// In a browser a <track> element owns one TextTrack: its `track`, which
// the video's `textTracks` lists, and whose mode the picker sets. And a
// video owns one TextTrackList, which fires `addtrack` a task after a
// track joins and `removetrack` a task after one leaves (HTML, "the
// track element"; "TextTrackList"). happy-dom differs three times, and
// each would hide what these scenarios assert:
//
// - it builds a new TextTrack on every read of `track`
//   (HTMLTrackElement.js, `get track`), its mode derived from the
//   `default` attribute, so a mode set through `textTracks` is gone on
//   the next read;
// - its TextTrack drops any mode but `showing` and `disabled`
//   (TextTrack.js, `set mode`), so a track set `hidden` — the mode that
//   still loads a track's file — would read as whatever it was before;
// - it builds a new TextTrackList on every read of `textTracks`
//   (HTMLMediaElement.js) and fires nothing on it, so the page's
//   listener for tracks joining never hears one, and its captions
//   button shows only if something else happens to re-read the tracks.
//
// Here each element keeps the first TextTrack it builds, holding any of
// the three modes, and each video keeps one list, which reads the
// video's tracks afresh and fires `addtrack` and `removetrack` a task
// after a track element joins the video through `appendChild` or leaves
// it through `remove` — the two ways the page adds and takes away its
// sidecar tracks. A track that joins or leaves any other way
// (`insertBefore`, `removeChild`, `append`, `addTextTrack`) fires
// nothing here. Mode changes fire
// nothing here; the browser model (browser-track-selection.ts) is the
// harness for scenarios about those.

interface Installed {
	uninstall(): void;
}

export function installStableTracks(): Installed {
	const trackDescriptor = Object.getOwnPropertyDescriptor(HTMLTrackElement.prototype, 'track');
	const build = trackDescriptor?.get;
	if (!build) throw new Error('happy-dom has no HTMLTrackElement.track getter to stabilise');
	const listDescriptor = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'textTracks');
	const freshList = listDescriptor?.get;
	if (!freshList)
		throw new Error('happy-dom has no HTMLMediaElement.textTracks getter to stabilise');
	const appendDescriptor = Object.getOwnPropertyDescriptor(Node.prototype, 'appendChild');
	const append = appendDescriptor?.value as Node['appendChild'] | undefined;
	if (!append) throw new Error('happy-dom has no Node.appendChild to watch');
	const removeDescriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'remove');
	const remove = removeDescriptor?.value as Element['remove'] | undefined;
	if (!remove) throw new Error('happy-dom has no Element.remove to watch');

	const owned = new WeakMap<HTMLTrackElement, TextTrack>();
	Object.defineProperty(HTMLTrackElement.prototype, 'track', {
		configurable: true,
		get(this: HTMLTrackElement) {
			let track = owned.get(this);
			if (!track) {
				const built = build.call(this) as TextTrack;
				let mode: TextTrackMode = built.mode;
				Object.defineProperty(built, 'mode', {
					configurable: true,
					get: () => mode,
					set: (next: TextTrackMode) => {
						if (next === 'showing' || next === 'hidden' || next === 'disabled') mode = next;
					}
				});
				track = built;
				owned.set(this, track);
			}
			return track;
		}
	});

	/** Each video's one TextTrackList: events on it, tracks read afresh. */
	const lists = new WeakMap<HTMLMediaElement, TextTrackList>();
	function listOf(video: HTMLMediaElement): TextTrackList {
		let list = lists.get(video);
		if (!list) {
			const events = new EventTarget();
			const fresh = () => freshList!.call(video) as TextTrackList;
			list = new Proxy(events, {
				get(target, prop) {
					if (
						prop === 'addEventListener' ||
						prop === 'removeEventListener' ||
						prop === 'dispatchEvent'
					)
						return (target[prop] as (...a: unknown[]) => unknown).bind(target);
					const now = fresh();
					const value = Reflect.get(now, prop, now);
					return typeof value === 'function' ? value.bind(now) : value;
				},
				has(_target, prop) {
					return Reflect.has(fresh(), prop);
				}
			}) as unknown as TextTrackList;
			lists.set(video, list);
		}
		return list;
	}
	const fire = (video: HTMLMediaElement, type: 'addtrack' | 'removetrack') =>
		setTimeout(() => listOf(video).dispatchEvent(new Event(type)), 0);

	Object.defineProperty(HTMLMediaElement.prototype, 'textTracks', {
		configurable: true,
		get(this: HTMLMediaElement) {
			return listOf(this);
		}
	});
	Object.defineProperty(Node.prototype, 'appendChild', {
		configurable: true,
		writable: true,
		value: function <T extends Node>(this: Node, node: T): T {
			const added = append.call(this, node) as T;
			if (node instanceof HTMLTrackElement && this instanceof HTMLMediaElement)
				fire(this, 'addtrack');
			return added;
		}
	});
	Object.defineProperty(Element.prototype, 'remove', {
		configurable: true,
		writable: true,
		value: function (this: Element): void {
			const from = this.parentNode;
			remove.call(this);
			if (this instanceof HTMLTrackElement && from instanceof HTMLMediaElement)
				fire(from, 'removetrack');
		}
	});

	return {
		uninstall() {
			if (trackDescriptor)
				Object.defineProperty(HTMLTrackElement.prototype, 'track', trackDescriptor);
			if (listDescriptor)
				Object.defineProperty(HTMLMediaElement.prototype, 'textTracks', listDescriptor);
			if (appendDescriptor) Object.defineProperty(Node.prototype, 'appendChild', appendDescriptor);
			if (removeDescriptor) Object.defineProperty(Element.prototype, 'remove', removeDescriptor);
		}
	};
}
