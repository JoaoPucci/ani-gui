//! The direct client as the pages a source asked by number reads.

use super::*;
use crate::error::AniError;

#[test]
fn a_read_cut_off_while_the_gate_still_held_it_is_the_gates_and_not_the_sites() {
    // The site never saw the request: the app's own pacing held it.
    let held = admitted(Err::<bool, _>(AniError::Timeout), true);
    assert!(matches!(held, Err(AniError::GateRefused)), "{held:?}");
    // Cut off with the request let through: the site was silent.
    let silent = admitted(Err::<bool, _>(AniError::Timeout), false);
    assert!(matches!(silent, Err(AniError::Timeout)), "{silent:?}");
    // Anything else passes as it came.
    assert!(matches!(admitted(Ok(true), true), Ok(true)));
    assert!(matches!(
        admitted(Err::<bool, _>(AniError::Network), true),
        Err(AniError::Network)
    ));
    // And the gate's failure counts against no site.
    assert_eq!(
        crate::sources::health::failure_of(&AniError::GateRefused),
        None
    );
}
