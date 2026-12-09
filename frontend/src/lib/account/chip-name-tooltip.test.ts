// @vitest-environment happy-dom
//
// The account chip carries its own name as a tooltip while it shows
// less of the account's name than the whole: cut by its cap, or folded
// away by the top bar to make room for the show's title. happy-dom lays
// nothing out, so the name's box is given by hand.
import { afterEach, describe, expect, it } from 'vitest';
import { chipNameTooltip, nameHidden } from './chip-name-tooltip';

class FakeObserver {
	static last: FakeObserver | null = null;
	targets: Element[] = [];
	constructor(readonly fire: () => void) {
		FakeObserver.last = this;
	}
	observe(el: Element) {
		this.targets.push(el);
	}
	disconnect() {
		this.targets = [];
	}
}

const LABEL = 'Account menu, signed in as averyveryverylong';

function chip() {
	const button = document.createElement('button');
	button.innerHTML =
		'<span class="account-chip-avatar"></span><span class="account-chip-name">averyveryverylong</span>';
	document.body.append(button);
	return { button, name: button.querySelector<HTMLElement>('.account-chip-name')! };
}

/** The name drawn `client` wide, holding `scroll`; not drawn at all
 *  when `client` is null. */
function draw(name: HTMLElement, scroll: number, client: number | null) {
	const rects = client === null ? [] : [{ width: client, height: 20 }];
	name.getClientRects = () => rects as unknown as DOMRectList;
	Object.defineProperty(name, 'scrollWidth', {
		configurable: true,
		value: client === null ? 0 : scroll
	});
	Object.defineProperty(name, 'clientWidth', { configurable: true, value: client ?? 0 });
}

afterEach(() => {
	document.body.innerHTML = '';
});

describe("the account chip's tooltip", () => {
	it('is not there while the name shows whole', () => {
		const { button, name } = chip();
		draw(name, 100, 100);
		chipNameTooltip(button, LABEL, { Observer: FakeObserver });
		expect(button.hasAttribute('title')).toBe(false);
	});

	it("is the button's name while the name is cut", () => {
		const { button, name } = chip();
		draw(name, 150, 110);
		chipNameTooltip(button, LABEL, { Observer: FakeObserver });
		expect(button.getAttribute('title')).toBe(LABEL);
	});

	it('comes when the bar folds the name away, and goes when it is drawn again', () => {
		const { button, name } = chip();
		draw(name, 100, 100);
		chipNameTooltip(button, LABEL, { Observer: FakeObserver });
		expect(FakeObserver.last?.targets).toEqual([name]);
		draw(name, 100, null);
		FakeObserver.last!.fire();
		expect(button.getAttribute('title')).toBe(LABEL);
		draw(name, 100, 100);
		FakeObserver.last!.fire();
		expect(button.hasAttribute('title')).toBe(false);
	});

	it('follows a new name once the chip holds it', () => {
		const { button, name } = chip();
		draw(name, 150, 110);
		const queue: (() => void)[] = [];
		const action = chipNameTooltip(button, LABEL, {
			Observer: FakeObserver,
			later: (read) => queue.push(read)
		});
		action.update('Account menu, signed in as someone');
		// Read once the chip holds it, not on the spot.
		expect(button.getAttribute('title')).toBe(LABEL);
		queue.shift()!();
		expect(button.getAttribute('title')).toBe('Account menu, signed in as someone');
	});

	it('stops watching when the chip goes, and reads nothing after', () => {
		const { button, name } = chip();
		draw(name, 100, 100);
		const queue: (() => void)[] = [];
		const action = chipNameTooltip(button, LABEL, {
			Observer: FakeObserver,
			later: (read) => queue.push(read)
		});
		action.update('another');
		action.destroy();
		expect(FakeObserver.last?.targets).toEqual([]);
		draw(name, 150, 110);
		queue.shift()!();
		expect(button.hasAttribute('title')).toBe(false);
	});

	it("watches with the page's own observer, and reads a new name in a microtask, when given nothing", async () => {
		const { button, name } = chip();
		draw(name, 150, 110);
		const action = chipNameTooltip(button, LABEL);
		expect(button.getAttribute('title')).toBe(LABEL);
		action.update('Account menu, signed in as someone');
		await Promise.resolve();
		expect(button.getAttribute('title')).toBe('Account menu, signed in as someone');
		action.destroy();
	});

	it('sets the tooltip once where it cannot watch the name, or the chip has none', () => {
		const { button } = chip();
		button.querySelector('.account-chip-name')!.remove();
		chipNameTooltip(button, LABEL, { Observer: undefined });
		expect(button.getAttribute('title')).toBe(LABEL);
	});

	it('reads a chip with no name part as showing none of it', () => {
		expect(nameHidden(null)).toBe(true);
	});
});
