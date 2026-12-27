/**
 * What the backend kept for a Continue row's show, read beside the
 * row's probe ($lib/history/row-checks, $lib/history/kept-counts): with
 * the switch off it checks the row at once; with it on it is held, and
 * checks the row once its wait is given up.
 */

import type { ContinueWatchingLoaderDeps } from './continue-watching-loader';
import type { KeptCount } from './kept-counts';
import { heldThrow, stillProbed, wanted, type RowCheckLoad, type RowJob } from './row-checks';

/** What the backend kept for the row, read beside its probe: a row with
 *  a count or a miss kept is checked from it, its probe taken out of
 *  the queue, or ended if it was sent. With `holdKept` (the switch on),
 *  the page is handed a way to do that later instead (`keptLands`), and
 *  the row waits for the site as one with nothing kept does. With
 *  nothing kept, or no read, the row waits for the site from now on
 *  (`onRowQueued`, at once when there is no read). */
export async function checkKept(
	job: RowJob,
	readKept: ContinueWatchingLoaderDeps['readKept'],
	load: RowCheckLoad
): Promise<void> {
	if (!readKept) return void load.deps.onRowQueued?.(job.entry.id);
	job.keptOut = true;
	let kept: KeptCount;
	try {
		kept = await readKept(job.match, await load.mode(job.match)).catch(() => null);
	} catch (thrown) {
		// The read could not be asked: what was held is told now, and
		// what comes after is told as it comes.
		job.keptOut = false;
		try {
			runHeld(job);
		} catch (also) {
			console.error('continue watching: a row could not be probed:', also);
		}
		throw thrown;
	}
	job.keptOut = false;
	if (load.signal.aborted) return;
	// Its probe got no answer first, or a step of the page's threw: what
	// was kept checks it before the page hears so.
	if (job.held.length > 0) return keptThenHeld(job, kept, load);
	// Its probe answered first, or the row is another show's now:
	// nothing more to say about it.
	if (!wanted(job, load)) return;
	if (kept === null) return void load.deps.onRowQueued?.(job.entry.id);
	const hold = load.deps.holdKept;
	if (!hold) return landKept(job, kept, load);
	hold(job.entry.id, () => keptLands(job, kept, load));
	load.deps.onRowQueued?.(job.entry.id);
}

/** The row's probe got no answer before its kept read did, or a step of
 *  the page's threw: checked from what was kept, if anything was, the
 *  probe did not check it, and it is still the row's; then the page is
 *  told what was held, whether or not that check threw. */
function keptThenHeld(job: RowJob, kept: KeptCount, load: RowCheckLoad) {
	try {
		if (kept !== null && !job.checked && stillProbed(job, load)) landKept(job, kept, load);
	} finally {
		runHeld(job);
	}
}

/** What was held for the row's kept read, told in order: a step that
 *  throws stops none after it, and the first throw is thrown once all
 *  have run. */
function runHeld(job: RowJob): void {
	const thrown: unknown[] = [];
	for (const step of job.held.splice(0)) {
		try {
			step();
		} catch (error) {
			thrown.push(error);
		}
	}
	if (thrown.length > 0) throw thrown[0];
}

/** The row's probe, `check` of `job`: a step of the page's that throws in it
 *  while the row's kept read is out is held for the read
 *  (`heldThrow`), the page told the probe is back. */
export async function probeHolding(
	job: RowJob,
	check: (job: RowJob) => Promise<void>,
	load: RowCheckLoad
) {
	try {
		await check(job);
	} catch (thrown) {
		if (!heldThrow(job, thrown)) throw thrown;
		load.deps.onRowBack?.(job.entry.id);
	}
}

/** The row is checked from what was kept, unless it was checked
 *  already, the page is gone, or the row is another show's now: its
 *  probe ended, or taken out of the queue. Whether it was. A probe the
 *  site gave no answer leaves the row to this. */
function keptLands(job: RowJob, kept: { count: number | null }, load: RowCheckLoad): boolean {
	if (load.signal.aborted || job.checked || !stillProbed(job, load)) return false;
	landKept(job, kept, load);
	return true;
}

function landKept(job: RowJob, kept: { count: number | null }, load: RowCheckLoad): void {
	job.settled = true;
	job.checked = true;
	job.stop.abort();
	const queued = load.queue.indexOf(job);
	if (queued >= 0) {
		load.queue.splice(queued, 1);
		load.dequeued();
	}
	if (typeof kept.count === 'number') load.finalize(job, kept.count, false);
	load.deps.onRowChecked?.(job.entry.id, job.match);
}
