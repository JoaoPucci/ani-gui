// Reactive props for a mounted download dialog, so a scenario can tell
// it the episodes it offers are being checked again, as the show page
// does while its check is out (`countPending`).

export const confirmProps = $state<{ open: boolean; countPending: boolean }>({
	open: true,
	countPending: false
});
