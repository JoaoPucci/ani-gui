/**
 * A time as the streaming sources' pages give it, on Settings and on
 * Diagnostics alike.
 */

/** `at` (milliseconds) as a row gives it, seen at `now`: the time on
 *  the same day, the day and the time before it. */
export function clockOf(at: number, now: number, locale: string): string {
	const sameDay = new Date(at).toDateString() === new Date(now).toDateString();
	const options: Intl.DateTimeFormatOptions = sameDay
		? { hour: '2-digit', minute: '2-digit' }
		: { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' };
	return new Intl.DateTimeFormat(locale, options).format(at);
}
