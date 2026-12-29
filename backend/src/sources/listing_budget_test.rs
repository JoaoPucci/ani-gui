//! The source with a list of its own as a play's plan asks it: within
//! the budget the play gives it, its health recorded, its subtitles
//! ordered for the viewer, and its file measured.

use std::sync::Arc;
use std::time::Duration;

use super::*;
use crate::offer::mode::decided;
use crate::offer::testing::{state_providing, NOWHERE};
use crate::provider_set::ProviderSet;
use crate::scraper::table_provider::TableProvider;
use crate::scratch::Scratch;
use crate::sources::health::{self, Failure, Health, Outcome};
use crate::sources::{registry, Addressing, Budget, Captions, Filing, RequestClass, SourceId};

const MASTER: &str = "https://cdn.invalid/a-show/master.m3u8";
const ASKED_AS: ProviderId = ProviderSet::TEST_DEFAULT;
const MEDIA: &str = "#EXTM3U\n#EXTINF:720,\na.ts\n#EXTINF:720.5,\nb.ts\n#EXT-X-ENDLIST\n";

fn table() -> TableProvider {
    TableProvider::one_show(
        "A Show",
        ("a-show-7", "A Show"),
        &[(7001, 1), (7002, 2)],
        &[7001, 7002],
        MASTER,
    )
}

fn state(table: &Arc<TableProvider>) -> Scratch<Arc<AppState>> {
    state_providing(
        NOWHERE,
        decided(true),
        ProviderSet::for_tests().with_stub(Arc::clone(table)),
    )
}

fn source(state: &Arc<AppState>) -> ListingSource {
    let descriptor = registry::descriptors()
        .find(|d| d.addressing == Addressing::ByOwnListing)
        .expect("a source with a list of its own");
    ListingSource::new(Arc::clone(state), descriptor, ASKED_AS)
}

fn id() -> SourceId {
    registry::descriptors()
        .find(|d| d.addressing == Addressing::ByOwnListing)
        .expect("one")
        .id
}

fn show() -> ShowQuery {
    ShowQuery {
        kitsu_id: "7".to_string(),
        title: "A Show".to_string(),
        aliases: Vec::new(),
        mal_id: None,
        episode_count: Some(2),
        year: None,
        subtype: None,
        status: None,
        filing: Filing::Unread,
        episodes: Vec::new(),
    }
}

const PLAY: Cx = Cx {
    class: RequestClass::ViewerPlay,
    site: SiteAccess::Open,
};

fn ask(number: &str, budget: Budget) -> EpisodeAsk {
    EpisodeAsk {
        episode: number.to_string(),
        audio: Audio::Sub,
        quality: "best".to_string(),
        version: None,
        captions: Captions::default(),
        budget,
    }
}

const HEARD: Budget = Budget {
    first_answer: None,
    total: Duration::from_secs(20),
};

const UNHEARD: Budget = Budget {
    first_answer: Some(Duration::from_secs(5)),
    total: Duration::from_secs(20),
};

async fn settled<T>(answer: impl std::future::Future<Output = T>) -> T {
    tokio::time::timeout(Duration::from_secs(600), answer)
        .await
        .expect("the source returned")
}

#[tokio::test]
async fn an_answer_is_recorded_in_the_sources_health() {
    let table = Arc::new(table());
    let state = state(&table);
    health::record(&state.cache_pool, id(), Outcome::Failed(Failure::AtOnce), 1);
    source(&state)
        .resolve(&PLAY, &show(), &ask("2", HEARD))
        .await
        .expect("served");
    assert!(matches!(
        health::kept(&state.cache_pool, id()),
        Health::Up { misses: 0, .. }
    ));
}

#[tokio::test]
async fn a_no_from_the_site_is_an_answer_too() {
    let table = Arc::new(table());
    let state = state(&table);
    health::record(&state.cache_pool, id(), Outcome::Failed(Failure::AtOnce), 1);
    let missed = source(&state)
        .resolve(&PLAY, &show(), &ask("9", HEARD))
        .await;
    assert!(
        matches!(missed, Err(SourceError::NoSuchEpisode)),
        "{missed:?}"
    );
    assert!(matches!(
        health::kept(&state.cache_pool, id()),
        Health::Up { .. }
    ));
}

#[tokio::test]
async fn a_site_that_does_not_answer_is_recorded_down() {
    let table = Arc::new(TableProvider::unreachable());
    let state = state(&table);
    let failed = source(&state)
        .resolve(&PLAY, &show(), &ask("1", HEARD))
        .await;
    assert!(
        matches!(failed, Err(SourceError::Unreachable(_))),
        "{failed:?}"
    );
    assert!(matches!(
        health::kept(&state.cache_pool, id()),
        Health::Down { .. }
    ));
}

#[tokio::test(start_paused = true)]
async fn a_site_silent_past_the_whole_budget_twice_in_a_row_is_cut_and_recorded_down() {
    let table = Arc::new(table().stalling());
    let state = state(&table);
    let started = tokio::time::Instant::now();
    let failed = settled(source(&state).resolve(&PLAY, &show(), &ask("1", HEARD))).await;
    assert!(
        matches!(failed, Err(SourceError::Unreachable(_))),
        "{failed:?}"
    );
    assert!(
        started.elapsed() <= Duration::from_secs(20),
        "{:?}",
        started.elapsed()
    );
    // One slow answer: counted, not yet a rest.
    assert!(matches!(
        health::kept(&state.cache_pool, id()),
        Health::Up { slow: 1, .. }
    ));
    let again = settled(source(&state).resolve(&PLAY, &show(), &ask("1", HEARD))).await;
    assert!(again.is_err(), "{again:?}");
    assert!(matches!(
        health::kept(&state.cache_pool, id()),
        Health::Down { .. }
    ));
}

#[tokio::test(start_paused = true)]
async fn a_prepared_play_cut_past_the_whole_budget_counts_nothing_against_the_source() {
    // Nobody waits on it, and the app paces it behind what a viewer
    // waits on: running out of time may be the app's own doing.
    let table = Arc::new(table().stalling());
    let state = state(&table);
    let preparing = Cx {
        class: RequestClass::Preparing,
        site: SiteAccess::Open,
    };
    let failed = settled(source(&state).resolve(&preparing, &show(), &ask("1", HEARD))).await;
    assert!(failed.is_err(), "{failed:?}");
    assert!(
        !matches!(health::kept(&state.cache_pool, id()), Health::Down { .. }),
        "{:?}",
        health::kept(&state.cache_pool, id())
    );
}

#[test]
fn a_prepared_play_is_paced_behind_what_a_viewer_waits_on() {
    use crate::scraper::gate::ScrapePriority;
    assert_eq!(
        row::priority(RequestClass::Preparing),
        ScrapePriority::Background
    );
    assert_eq!(
        row::priority(RequestClass::CardCheck),
        ScrapePriority::Background
    );
    for class in [
        RequestClass::ViewerPlay,
        RequestClass::ShowPage,
        RequestClass::Recheck,
    ] {
        assert_eq!(
            row::priority(class),
            ScrapePriority::Interactive,
            "{class:?}"
        );
    }
}

#[tokio::test(start_paused = true)]
async fn a_site_not_heard_this_launch_must_answer_first_within_five_seconds() {
    let table = Arc::new(table().delaying(Duration::from_secs(6)));
    let state = state(&table);
    let started = tokio::time::Instant::now();
    let failed = settled(source(&state).resolve(&PLAY, &show(), &ask("1", UNHEARD))).await;
    assert!(
        matches!(failed, Err(SourceError::Unreachable(_))),
        "{failed:?}"
    );
    assert_eq!(started.elapsed(), Duration::from_secs(5));
    // A first answer missed is a slow answer: counted, and a second in
    // a row rests the site.
    assert!(matches!(
        health::kept(&state.cache_pool, id()),
        Health::Up { slow: 1, .. }
    ));
    let again = settled(source(&state).resolve(&PLAY, &show(), &ask("1", UNHEARD))).await;
    assert!(again.is_err(), "{again:?}");
    assert!(matches!(
        health::kept(&state.cache_pool, id()),
        Health::Down { .. }
    ));
}

#[tokio::test(start_paused = true)]
async fn a_first_answer_missed_by_a_request_nobody_waits_on_counts_nothing() {
    // The quiet check beside a guessed card's play is not paced, but
    // nobody waits on it: missing its first answer rests no site.
    let table = Arc::new(table().delaying(Duration::from_secs(6)));
    let state = state(&table);
    let quiet = Cx {
        class: RequestClass::QuietRecheck,
        site: crate::sources::SiteAccess::Open,
    };
    let failed = settled(source(&state).resolve(&quiet, &show(), &ask("1", UNHEARD))).await;
    assert!(
        matches!(failed, Err(SourceError::Unreachable(_))),
        "{failed:?}"
    );
    assert_eq!(health::kept(&state.cache_pool, id()), Health::default());
}

#[tokio::test(start_paused = true)]
async fn a_site_that_answers_first_within_five_seconds_has_the_rest_of_its_budget() {
    let table = Arc::new(table().delaying(Duration::from_secs(3)));
    let state = state(&table);
    let served = settled(source(&state).resolve(&PLAY, &show(), &ask("1", UNHEARD))).await;
    assert!(served.is_ok(), "{served:?}");
}

#[tokio::test]
async fn whether_the_site_was_heard_this_launch_is_the_gates_word() {
    let table = Arc::new(table());
    let state = state(&table);
    let source = source(&state);
    assert!(!source.heard_this_launch());
    source
        .resolve(&PLAY, &show(), &ask("1", HEARD))
        .await
        .expect("served");
    assert!(source.heard_this_launch());
}

#[tokio::test]
async fn the_file_is_measured_through_the_sites_own_client() {
    let table = Arc::new(table().playlist(MASTER, MEDIA.to_string()));
    let state = state(&table);
    let source = source(&state);
    let served = source
        .resolve(&PLAY, &show(), &ask("1", HEARD))
        .await
        .expect("served");
    assert_eq!(source.measure(&PLAY, &served).await, Some(1_440.5));
}

#[tokio::test]
async fn a_prepared_plays_file_is_measured_behind_what_a_viewer_waits_on() {
    // With the site's breaker open, the gate refuses what is paced and
    // lets a viewer's request through: a prepared play's measurement
    // asks the site nothing.
    let table = Arc::new(table().playlist(MASTER, MEDIA.to_string()));
    let state = state(&table);
    let source = source(&state);
    let served = source
        .resolve(&PLAY, &show(), &ask("1", HEARD))
        .await
        .expect("served");
    let gate = crate::commands::providers::gate_of(&state, ASKED_AS);
    for _ in 0..crate::scraper::gate::FAILURE_THRESHOLD {
        gate.record(
            crate::scraper::gate::ScrapeOutcome::Failure,
            tokio::time::Instant::now(),
        );
    }
    let preparing = Cx {
        class: RequestClass::Preparing,
        site: SiteAccess::Open,
    };
    let playlists = |table: &TableProvider| {
        table.count(|a| matches!(a, crate::scraper::table_provider::Asked::Playlist(_)))
    };
    let before = playlists(&table);
    assert_eq!(source.measure(&preparing, &served).await, None);
    assert_eq!(playlists(&table), before, "{:?}", table.asked());
    assert_eq!(source.measure(&PLAY, &served).await, Some(1_440.5));
}

#[test]
fn the_viewers_choice_and_language_come_from_the_ask() {
    let captions = Captions {
        remembered: Some("es-419".into()),
        locale: "pt-BR".into(),
    };
    let wanted = wanted(&captions, "en");
    assert_eq!(wanted.remembered, Some("es-419"));
    assert_eq!(wanted.locale, "pt-BR");
}

#[test]
fn captions_off_is_no_choice_and_no_language_is_the_configured_one() {
    let captions = Captions {
        remembered: Some("off".into()),
        locale: String::new(),
    };
    let wanted = wanted(&captions, "ru");
    assert_eq!(wanted.remembered, None);
    assert_eq!(wanted.locale, "ru");
}
