//! The kept filing of a show alone on its entry, against the episode a
//! play asks for.

use super::*;
use proptest::prelude::*;

proptest! {
    /// A play past the episode the hosts confirmed, within the count,
    /// asks them again; any other ask is served as the row stands.
    #[test]
    fn a_play_past_the_held_bound_within_the_count_asks_again(
        through in 0u32..60,
        confirm_at in 0u32..60,
        want in proptest::option::of(0u32..70),
    ) {
        let served = Kept::Alone(through).for_episode(confirm_at, want).is_some();
        let plain = Kept::Alone(through).for_episode(confirm_at, None).is_some();
        let past = want.is_some_and(|w| w > through && w <= confirm_at);
        prop_assert_eq!(served, plain && !past);
        if let Some(Some((_, held))) = Kept::Alone(through).for_episode(confirm_at, want) {
            prop_assert_eq!(held, through);
        }
    }
}

proptest! {
    /// An ask is made again only for the newest while the row holds the
    /// one before it; a shared entry's map and an unexplained filing do
    /// not read the episode asked for at all.
    #[test]
    fn only_the_newest_past_the_bound_is_asked_again(
        through in 0u32..60,
        confirm_at in 0u32..60,
        want in proptest::option::of(0u32..70),
    ) {
        let plain = Kept::Alone(through).for_episode(confirm_at, None).is_some();
        let served = Kept::Alone(through).for_episode(confirm_at, want).is_some();
        if plain && !served {
            prop_assert_eq!(want, Some(confirm_at));
            prop_assert_eq!(confirm_at, through + 1);
        }
        prop_assert!(matches!(Kept::Unexplained.for_episode(confirm_at, want), Some(None)));
    }
}
