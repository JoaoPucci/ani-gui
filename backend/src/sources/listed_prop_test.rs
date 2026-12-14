//! The Settings list and the write's refusal over every list a file
//! can hold and every set of sources a build can build.

use super::*;
use proptest::prelude::*;

fn list() -> impl Strategy<Value = Vec<String>> {
    let known: Vec<String> = ORDER.iter().map(|id| id.label().to_string()).collect();
    proptest::collection::vec(
        prop_oneof![proptest::sample::select(known), "\\PC{0,12}",],
        0..8,
    )
}

fn buildable() -> impl Strategy<Value = Vec<bool>> {
    proptest::collection::vec(any::<bool>(), ORDER.len())
}

proptest! {
    /// At most one switch is locked, and one is exactly when a single
    /// source this build can build is on: the one locked.
    #[test]
    fn one_lock_exactly_when_one_usable_source_is_on(list in list(), can in buildable()) {
        let rows = listed(&list, |id| can[id.position()]);
        let usable_on: Vec<SourceId> =
            rows.iter().filter(|r| r.on && r.usable_here).map(|r| r.id).collect();
        let locked: Vec<SourceId> = rows.iter().filter(|r| r.locked).map(|r| r.id).collect();
        if usable_on.len() == 1 {
            prop_assert_eq!(locked, usable_on);
        } else {
            prop_assert!(locked.is_empty());
        }
    }

    /// Whenever this build can build anyone, someone it can build is
    /// on, and the rows agree with the switches the offer reads.
    #[test]
    fn the_rows_are_the_switches_the_offer_reads(list in list(), can in buildable()) {
        let can_build = |id: SourceId| can[id.position()];
        let rows = listed(&list, can_build);
        let seated = switches(&list).buildable(can_build);
        for row in &rows {
            prop_assert_eq!(row.usable_here, can_build(row.id));
            if row.usable_here {
                prop_assert_eq!(row.on, seated.contains(&row.id), "{:?}", row.id);
            }
            prop_assert!(row.on || !row.locked);
            prop_assert!(!row.on || row.still_served_by.is_empty());
        }
        if can.iter().any(|c| *c) {
            prop_assert!(rows.iter().any(|r| r.on && r.usable_here));
        }
    }

    /// A refused write is exactly one that changes which sources are
    /// switched off and leaves none this build can build on, on a
    /// build that can build one: with nobody to keep on, there is
    /// nothing for a refusal to keep.
    #[test]
    fn refused_exactly_when_a_change_leaves_nobody(
        was in list(),
        now in list(),
        can in buildable(),
    ) {
        let can_build = |id: SourceId| can[id.position()];
        let off = |list: &[String]| -> Vec<SourceId> {
            ORDER.iter().copied().filter(|id| list.iter().any(|l| l == id.label())).collect()
        };
        let changed = off(&was) != off(&now);
        let someone = ORDER.iter().any(|id| can_build(*id) && !off(&now).contains(id));
        prop_assert_eq!(
            refused(&was, &now, can_build),
            changed && can.iter().any(|c| *c) && !someone
        );
        prop_assert!(!refused(&now, &now, can_build));
    }
}
