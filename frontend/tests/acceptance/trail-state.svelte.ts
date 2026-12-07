// A trail the breadcrumb is mounted on and that a test then changes in
// place, as a page does when its data arrives: a rune, so the mounted
// component hears of it.
import type { BreadcrumbSegment } from '../../src/lib/breadcrumb';

export const trailState = $state<{ segments: BreadcrumbSegment[] }>({ segments: [] });
