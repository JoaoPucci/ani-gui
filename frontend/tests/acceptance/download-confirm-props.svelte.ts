// Reactive props for a mounted download dialog, so a scenario can move
// them as the page that opens it does: tell it the episodes it offers
// are being checked again (`countPending`) or could not be
// (`countUnchecked`), hand it the count that check
// brings (`availableEpisodes`), or what the Settings and the download
// folder's read bring late (`quality`, `defaultDir`).

export const confirmProps = $state<{
	open: boolean;
	countPending: boolean;
	countUnchecked: boolean;
	availableEpisodes: number | null;
	defaultDir: string;
	quality: string;
}>({
	open: true,
	countPending: false,
	countUnchecked: false,
	availableEpisodes: null,
	defaultDir: '/dl',
	quality: 'best'
});
