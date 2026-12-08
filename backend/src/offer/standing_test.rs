//! The sources the offer asks, read through its one seam.

use super::*;
use crate::offer::mode::on_in;
use crate::offer::testing::{state_switched, NOWHERE};

#[tokio::test]
async fn every_source_with_an_implementation_is_seated_usable_in_the_order_asked() {
    let state = state_switched(NOWHERE, true);
    let on = on_in(&state).await;
    let seated = seated(&state, on);
    let built: Vec<_> = registry::ORDER
        .iter()
        .filter(|id| registry::source(**id, &state).is_some())
        .map(|id| id.descriptor())
        .collect();
    assert!(!built.is_empty(), "no source has an implementation");
    assert_eq!(seated.len(), built.len());
    for (seat, descriptor) in seated.iter().zip(built) {
        assert!(std::ptr::eq(seat.source.descriptor(), descriptor));
        assert_eq!(seat.standing, Standing::Usable);
    }
}
