// The words of the notice a progress save whose connection dropped puts
// up. Named here before they are written: nothing reads them yet.

import type { Provider } from './types';
import type { ShowName } from './show-name';

export type { ShowName } from './show-name';

/** What the notice says while the save of `episode` of `show` to
 *  `provider` is tried again. */
export function retryingText(provider: Provider, show: ShowName, episode: number): string {
	void [provider, show, episode];
	return '';
}

/** What the notice says once that save could not be made. */
export function unsavedText(provider: Provider, show: ShowName, episode: number): string {
	void [provider, show, episode];
	return '';
}
