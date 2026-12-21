// Reactive props for a mounted download dialog, so a scenario can move
// them as the page that opens it does: tell it the episodes it offers
// are being checked again (`countPending`), hand it the count that check
// brings (`availableEpisodes`), or the download folder read late
// (`defaultDir`).

export const confirmProps = $state<{
	open: boolean;
	countPending: boolean;
	availableEpisodes: number | null;
	defaultDir: string;
}>({
	open: true,
	countPending: false,
	availableEpisodes: null,
	defaultDir: '/dl'
});
