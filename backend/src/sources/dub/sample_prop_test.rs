//! Properties of the self-check's sampler: one play in every
//! [`EVERY`] on an install, and each play sampled by the installs of
//! one offset in [`EVERY`].

use super::{sampled, EVERY};
use proptest::prelude::*;

proptest! {
    #[test]
    fn any_run_of_every_plays_holds_exactly_one_sample(start in any::<u64>(), offset in any::<u64>()) {
        let start = start.min(u64::MAX - EVERY);
        let hits = (start..start + EVERY).filter(|seen| sampled(*seen, offset)).count();
        prop_assert_eq!(hits, 1);
    }

    #[test]
    fn each_play_is_sampled_by_one_offset_in_every(seen in any::<u64>(), base in any::<u64>()) {
        // Installs with offsets spread over one run of EVERY sample a
        // given play once between them: no play is every install's.
        let base = base.min(u64::MAX - EVERY);
        let by = (base..base + EVERY).filter(|offset| sampled(seen, *offset)).count();
        prop_assert_eq!(by, 1);
    }

    #[test]
    fn an_offset_reads_modulo_every(seen in any::<u64>(), offset in any::<u64>()) {
        prop_assert_eq!(sampled(seen, offset), sampled(seen, offset % EVERY));
    }

    #[test]
    fn samples_are_every_apart(seen in 0..u64::MAX - EVERY, offset in any::<u64>()) {
        prop_assert_eq!(sampled(seen, offset), sampled(seen + EVERY, offset));
    }
}

#[test]
fn offset_zero_samples_the_first_play_and_the_twenty_first() {
    let taken: Vec<u64> = (0..45).filter(|seen| sampled(*seen, 0)).collect();
    assert_eq!(taken, vec![0, 20, 40]);
}

#[test]
fn offset_three_samples_the_eighteenth_play() {
    // Seventeen plays counted before it: 17 + 3 is a whole run.
    let taken: Vec<u64> = (0..40).filter(|seen| sampled(*seen, 3)).collect();
    assert_eq!(taken, vec![17, 37]);
}
