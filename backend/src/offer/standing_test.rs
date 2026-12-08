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

use crate::sources::by_number::testing::StoodIn;
use crate::sources::health::{self, Failure, Outcome};
use crate::sources::registry::{SourceId, ORDER};

/// A state with a site stood in for each source asked by number, the
/// switch on, and `off` listed as switched off in its settings.
fn standing_in(off: &[SourceId]) -> crate::scratch::Scratch<Arc<AppState>> {
    standing_with_sites(off, ORDER)
}

/// As [`standing_in`], with a site stood in only for the sources in
/// `sites`: a source asked by number with none is not built, as in a
/// build where no transport resolves.
fn standing_with_sites(
    off: &[SourceId],
    sites: &[SourceId],
) -> crate::scratch::Scratch<Arc<AppState>> {
    let mut providers = crate::provider_set::ProviderSet::for_tests();
    for id in sites {
        providers = providers.with_site(*id, Arc::new(StoodIn::default()));
    }
    let state = crate::offer::testing::state_providing(
        NOWHERE,
        crate::offer::mode::decided(true),
        providers,
    );
    let config = crate::config::Config {
        sources_off: off.iter().map(|id| id.label().to_string()).collect(),
        ..crate::config::Config::default()
    };
    crate::config::write_config(&state.config_path, &config).expect("settings written");
    state
}

fn ids(seated: &[Seated]) -> Vec<SourceId> {
    seated
        .iter()
        .map(|seat| seat.source.descriptor().id)
        .collect()
}

#[tokio::test]
async fn a_source_switched_off_is_not_seated_and_the_rest_keep_their_order() {
    let state = standing_in(&[ORDER[1]]);
    let on = on_in(&state).await;
    assert_eq!(ids(&seated(&state, on)), vec![ORDER[0], ORDER[2]]);
    let state = standing_in(&[]);
    let on = on_in(&state).await;
    assert_eq!(ids(&seated(&state, on)), ORDER.to_vec());
}

#[tokio::test]
async fn settings_that_switch_every_source_off_keep_the_first_seated() {
    let state = standing_in(ORDER);
    let on = on_in(&state).await;
    assert_eq!(ids(&seated(&state, on)), vec![ORDER[0]]);
}

#[tokio::test]
async fn a_source_down_is_seated_unusable_until_its_trial_is_due() {
    let state = standing_in(&[]);
    let now = crate::sources::facts::now();
    health::record(
        &state.cache_pool,
        ORDER[0],
        Outcome::Failed(Failure::AtOnce),
        now,
    );
    let on = on_in(&state).await;
    let seats = seated(&state, on);
    assert_eq!(ids(&seats), ORDER.to_vec(), "down is not off");
    assert_eq!(seats[0].standing, Standing::Unusable);
    assert!(seats[1..]
        .iter()
        .all(|seat| seat.standing == Standing::Usable));
    // Due a trial: something a viewer does may ask it.
    let state = standing_in(&[]);
    health::record(
        &state.cache_pool,
        ORDER[0],
        Outcome::Failed(Failure::AtOnce),
        now - health::backoff(1),
    );
    let on = on_in(&state).await;
    assert_eq!(seated(&state, on)[0].standing, Standing::Usable);
}

#[tokio::test]
async fn the_witnesses_are_the_usable_sources_asked_by_number_that_are_switched_on() {
    let by_number: Vec<SourceId> = ORDER
        .iter()
        .copied()
        .filter(|id| crate::sources::registry::witness(*id, &standing_in(&[])).is_some())
        .collect();
    assert!(by_number.len() >= 2, "{by_number:?}");
    let state = standing_in(&[]);
    let on = on_in(&state).await;
    let named = |state: &Arc<AppState>| {
        witnesses(state, on)
            .iter()
            .map(|witness| witness.id())
            .collect::<Vec<_>>()
    };
    assert_eq!(named(&state), by_number);
    let state = standing_in(&[by_number[0]]);
    assert_eq!(named(&state), by_number[1..].to_vec());
    let state = standing_in(&[]);
    health::record(
        &state.cache_pool,
        by_number[1],
        Outcome::Failed(Failure::AtOnce),
        crate::sources::facts::now(),
    );
    let mut usable = by_number.clone();
    usable.remove(1);
    assert_eq!(named(&state), usable);
}

/// The sources that can be built in `state`, in the order asked in.
fn built(state: &Arc<AppState>) -> Vec<SourceId> {
    ORDER
        .iter()
        .copied()
        .filter(|id| registry::source(*id, state).is_some())
        .collect()
}

/// The sources asked by number, which a build with no transport cannot
/// build.
fn by_number() -> Vec<SourceId> {
    ORDER
        .iter()
        .copied()
        .filter(|id| crate::sources::registry::clients::direct_site(*id).is_some())
        .collect()
}

#[tokio::test]
async fn with_no_transport_and_every_source_off_the_one_that_can_be_built_is_seated() {
    let state = standing_with_sites(ORDER, &[]);
    let can = built(&state);
    assert!(!can.is_empty() && can.len() < ORDER.len(), "{can:?}");
    let on = on_in(&state).await;
    assert_eq!(ids(&seated(&state, on)), vec![can[0]]);
    assert!(witnesses(&state, on).is_empty());
}

#[tokio::test]
async fn with_no_transport_and_the_one_that_can_be_built_off_it_is_still_seated() {
    // Only the sources that cannot be built are left on: switched on
    // or not, nobody could be asked, so the first that can be built is
    // kept on.
    let state = standing_with_sites(&[], &[]);
    let can = built(&state);
    let state = standing_with_sites(&can, &[]);
    let on = on_in(&state).await;
    assert_eq!(ids(&seated(&state, on)), vec![can[0]]);
}

#[tokio::test]
async fn every_source_off_keeps_the_first_that_can_be_built_seated_and_witnessing() {
    // One source asked by number can be built, and it is not the first.
    let last = *by_number().last().expect("a source asked by number");
    assert_ne!(last, ORDER[0]);
    let state = standing_with_sites(ORDER, &[last]);
    let on = on_in(&state).await;
    assert_eq!(ids(&seated(&state, on)), vec![last]);
    let named: Vec<_> = witnesses(&state, on).iter().map(|w| w.id()).collect();
    assert_eq!(named, vec![last]);
}

proptest::proptest! {
    #![proptest_config(proptest::prelude::ProptestConfig::with_cases(48))]

    /// Whatever the settings switch off and whichever sources asked by
    /// number can be built, someone that can be built is seated, and
    /// every source seated can be built and is either switched on or
    /// the one kept on for want of any other.
    #[test]
    fn someone_that_can_be_built_is_always_seated(
        off in proptest::sample::subsequence(ORDER.to_vec(), 0..=ORDER.len()),
        sites in proptest::sample::subsequence(by_number(), 0..=by_number().len()),
    ) {
        let state = standing_with_sites(&off, &sites);
        let can = built(&state);
        let on = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("runtime")
            .block_on(on_in(&state));
        let seats = ids(&seated(&state, on));
        proptest::prop_assert!(!can.is_empty());
        proptest::prop_assert!(!seats.is_empty(), "off {:?} sites {:?}", off, sites);
        for id in &seats {
            proptest::prop_assert!(can.contains(id));
        }
        let wanted: Vec<_> = can.iter().copied().filter(|id| !off.contains(id)).collect();
        if wanted.is_empty() {
            proptest::prop_assert_eq!(&seats, &vec![can[0]]);
        } else {
            proptest::prop_assert_eq!(&seats, &wanted);
        }
    }
}
