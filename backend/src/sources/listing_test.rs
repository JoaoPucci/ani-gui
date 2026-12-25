//! A source with a list of its own, asked through a table standing
//! in for its site: what it says of a show, what it keeps, and that
//! it asks nothing when it may not.

use std::sync::Arc;

use super::*;
use crate::commands::availability::{cache_key, AvailabilityResponse, UnsettledReason};
use crate::commands::play_native_resolve::NativeError;
use crate::commands::play_native_versions::VersionKind;
use crate::error::AniError;
use crate::offer::mode::decided;
use crate::offer::testing::{state_providing, NOWHERE};
use crate::provider_set::ProviderSet;
use crate::scraper::table_provider::{Asked, TableProvider};
use crate::scratch::Scratch;
use crate::sources::{registry, Addressing, Filing, RequestClass, Version};

const MASTER: &str = "https://cdn.invalid/a-show/master.m3u8";
const ASKED_AS: ProviderId = ProviderSet::TEST_DEFAULT;

/// A site listing one show of two episodes, both playing in sub.
fn site() -> Arc<TableProvider> {
    Arc::new(TableProvider::one_show(
        "A Show",
        ("a-show-7", "A Show"),
        &[(7001, 1), (7002, 2)],
        &[7001, 7002],
        MASTER,
    ))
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

const fn cx(class: RequestClass, site: SiteAccess) -> Cx {
    Cx { class, site }
}

const OPEN: Cx = cx(RequestClass::ShowPage, SiteAccess::Open);
const CLOSED: Cx = cx(RequestClass::ShowPage, SiteAccess::Closed);

fn two_episodes() -> Survey {
    Survey {
        reach: Some(2),
        extras: Vec::new(),
        versions: Vec::new(),
    }
}

fn episode(number: &str) -> EpisodeAsk {
    EpisodeAsk {
        episode: number.to_string(),
        audio: Audio::Sub,
        quality: "best".to_string(),
        version: None,
        captions: crate::sources::contract::Captions::default(),
        budget: crate::sources::contract::Budget::default(),
    }
}

/// A failure told by its kind alone, so two answers can be compared.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Unreachable,
    NotCarried,
    NothingNamed,
    NoSuchEpisode,
    Inconclusive,
}

fn kind(failed: &SourceError) -> Kind {
    match failed {
        SourceError::Unreachable(_) => Kind::Unreachable,
        SourceError::NotCarried => Kind::NotCarried,
        SourceError::NothingNamed => Kind::NothingNamed,
        SourceError::NoSuchEpisode => Kind::NoSuchEpisode,
        SourceError::Inconclusive => Kind::Inconclusive,
    }
}

fn told<T>(answer: Result<T, SourceError>) -> Result<T, Kind> {
    answer.map_err(|failed| kind(&failed))
}

async fn survey(source: &ListingSource, cx: &Cx, audio: Audio) -> Result<Survey, Kind> {
    told(source.survey(cx, &show(), audio, Ceiling::Count(2)).await)
}

async fn carries(source: &ListingSource, cx: &Cx, audio: Audio) -> Result<bool, Kind> {
    told(source.carries(cx, &show(), audio).await)
}

async fn resolve(source: &ListingSource, cx: &Cx, number: &str) -> Result<Served, Kind> {
    told(source.resolve(cx, &show(), &episode(number)).await)
}

fn reading(answer: &AvailabilityResponse, provider: ProviderId) -> Result<Survey, Kind> {
    told(read(answer, provider))
}

#[tokio::test]
async fn a_survey_is_the_released_check_of_the_sources_list_and_keeps_its_row() {
    let table = site();
    let state = state(&table);
    let source = source(&state);
    assert!(std::ptr::eq(
        source.descriptor(),
        registry::descriptors()
            .find(|d| d.addressing == Addressing::ByOwnListing)
            .expect("one")
    ));

    let said = survey(&source, &OPEN, Audio::Sub).await;
    assert_eq!(said, Ok(two_episodes()));
    assert!(table.count(|a| matches!(a, Asked::Search(_))) > 0);
    // The row is the released check's own, under its key.
    let row = crate::cache::meta_cache_get(&state.cache_pool, &cache_key("7", "sub"))
        .expect("readable")
        .expect("kept");
    let row: AvailabilityResponse = serde_json::from_str(&row).expect("a row");
    assert_eq!(row.provider, Some(ASKED_AS));
    assert_eq!(row.episode_count, Some(2));
}

#[tokio::test]
async fn not_allowed_its_site_a_source_answers_from_its_kept_row_and_asks_nothing() {
    let table = site();
    let state = state(&table);
    let source = source(&state);

    // Nothing kept: nothing was asked, and nothing is said.
    for class in [
        RequestClass::ShowPage,
        RequestClass::CardCheck,
        RequestClass::Recheck,
    ] {
        let closed = cx(class, SiteAccess::Closed);
        assert_eq!(
            survey(&source, &closed, Audio::Sub).await,
            Err(Kind::Inconclusive)
        );
        assert_eq!(
            carries(&source, &closed, Audio::Sub).await,
            Err(Kind::Inconclusive)
        );
    }
    assert_eq!(table.asked(), []);

    survey(&source, &OPEN, Audio::Sub).await.expect("listed");
    let asked = table.asked().len();
    assert_eq!(
        survey(&source, &CLOSED, Audio::Sub).await,
        Ok(two_episodes())
    );
    assert_eq!(carries(&source, &CLOSED, Audio::Sub).await, Ok(true));
    // The other audio has a row of its own, and none was kept.
    assert_eq!(
        survey(&source, &CLOSED, Audio::Dub).await,
        Err(Kind::Inconclusive)
    );
    assert_eq!(table.asked().len(), asked, "a closed site was asked");
}

#[tokio::test]
async fn a_kept_row_answers_an_open_survey_until_a_viewer_asks_to_check_again() {
    let table = site();
    let state = state(&table);
    let source = source(&state);
    let ask = |class| {
        let source = &source;
        async move { survey(source, &cx(class, SiteAccess::Open), Audio::Sub).await }
    };
    assert_eq!(ask(RequestClass::ShowPage).await, Ok(two_episodes()));
    let asked = table.asked().len();
    assert_eq!(ask(RequestClass::ShowPage).await, Ok(two_episodes()));
    assert_eq!(ask(RequestClass::CardCheck).await, Ok(two_episodes()));
    assert_eq!(table.asked().len(), asked, "the kept row was not served");
    assert_eq!(ask(RequestClass::Recheck).await, Ok(two_episodes()));
    assert!(table.asked().len() > asked, "the site was not asked again");
}

/// The kept row of `show()` in sub, aged past its window.
fn expire_kept_row(state: &AppState) {
    let key = cache_key(&show().kitsu_id, Audio::Sub.mode());
    let seen = crate::cache::meta_cache_row(&state.cache_pool, &key)
        .expect("read")
        .expect("a kept row");
    assert!(crate::cache::meta_cache_shorten(&state.cache_pool, &key, &seen, 0).expect("aged"));
}

#[tokio::test]
async fn a_check_again_closed_to_the_site_is_told_how_far_the_source_was_seen() {
    // A viewer's ask to check again reaches a source closed to it only
    // when the source cannot be asked or its site has just failed the
    // ask, and what it says then is read for what exists and cannot be
    // played now, never for what plays. So its row is read past its
    // window, where any other closed read is told nothing.
    let table = site();
    let state = state(&table);
    let source = source(&state);
    survey(&source, &OPEN, Audio::Sub).await.expect("listed");
    let asked = table.asked().len();
    expire_kept_row(&state);
    let recheck = cx(RequestClass::Recheck, SiteAccess::Closed);
    assert_eq!(
        survey(&source, &CLOSED, Audio::Sub).await,
        Err(Kind::Inconclusive)
    );
    assert_eq!(
        survey(&source, &recheck, Audio::Sub).await,
        Ok(two_episodes())
    );
    assert_eq!(table.asked().len(), asked, "a closed site was asked");
}

#[tokio::test]
async fn a_check_again_closed_to_the_site_reads_no_lapsed_no() {
    // A "no" past its window says nothing, even to a check again: the
    // episodes it is read for are the ones a source was seen with.
    let table = Arc::new(TableProvider::new());
    let state = state(&table);
    let source = source(&state);
    assert_eq!(
        survey(&source, &OPEN, Audio::Sub).await,
        Err(Kind::NotCarried)
    );
    expire_kept_row(&state);
    let recheck = cx(RequestClass::Recheck, SiteAccess::Closed);
    assert_eq!(
        survey(&source, &recheck, Audio::Sub).await,
        Err(Kind::Inconclusive)
    );
}

#[tokio::test]
async fn a_list_that_finds_nothing_says_the_show_is_not_carried_and_keeps_that() {
    let table = Arc::new(TableProvider::new());
    let state = state(&table);
    let source = source(&state);
    assert_eq!(
        survey(&source, &OPEN, Audio::Sub).await,
        Err(Kind::NotCarried)
    );
    assert_eq!(carries(&source, &OPEN, Audio::Sub).await, Ok(false));
    // The source answered, so its "no" stands while it is kept.
    assert_eq!(
        survey(&source, &CLOSED, Audio::Sub).await,
        Err(Kind::NotCarried)
    );
    assert_eq!(carries(&source, &CLOSED, Audio::Sub).await, Ok(false));
}

#[tokio::test]
async fn a_site_that_does_not_answer_is_unreachable_and_nothing_is_kept() {
    let table = Arc::new(TableProvider::unreachable());
    let state = state(&table);
    let source = source(&state);
    let failed = source
        .survey(&OPEN, &show(), Audio::Sub, Ceiling::Count(2))
        .await
        .expect_err("the site is down");
    assert_eq!(kind(&failed), Kind::Unreachable);
    assert!(failed.feeds_health(), "{failed:?}");
    assert_eq!(
        survey(&source, &CLOSED, Audio::Sub).await,
        Err(Kind::Inconclusive)
    );
}

#[tokio::test]
async fn an_episode_is_resolved_by_the_released_resolve_of_this_sources_provider() {
    let table = site();
    let state = state(&table);
    let source = source(&state);
    let served = resolve(
        &source,
        &cx(RequestClass::ViewerPlay, SiteAccess::Open),
        "2",
    )
    .await
    .expect("episode 2 plays");
    assert_eq!(served.stream.url, MASTER);
    assert_eq!(served.length_secs, None);
    assert_eq!(served.audio_languages, Vec::<String>::new());
    assert!(table.count(|a| matches!(a, Asked::Master(7002, _))) > 0);
    // What the resolve learned is kept as the check keeps it.
    assert_eq!(
        survey(&source, &CLOSED, Audio::Sub)
            .await
            .map(|survey| survey.holds_anything()),
        Ok(true)
    );
}

#[tokio::test]
async fn an_episode_the_listing_lacks_is_no_such_episode() {
    let table = site();
    let state = state(&table);
    let source = source(&state);
    assert_eq!(
        resolve(
            &source,
            &cx(RequestClass::ViewerPlay, SiteAccess::Open),
            "9"
        )
        .await,
        Err(Kind::NoSuchEpisode)
    );
}

#[tokio::test]
async fn not_allowed_its_site_a_source_resolves_nothing_and_asks_nothing() {
    let table = site();
    let state = state(&table);
    let source = source(&state);
    assert_eq!(
        resolve(
            &source,
            &cx(RequestClass::ViewerPlay, SiteAccess::Closed),
            "1"
        )
        .await,
        Err(Kind::Inconclusive)
    );
    assert_eq!(table.asked(), []);
}

#[tokio::test]
async fn a_source_serves_only_its_own_providers_stream() {
    // The state walks two providers. The source asked through the
    // second never plays what the first lists.
    let listed = site();
    let empty = Arc::new(TableProvider::new().answering_as(ProviderId::TestB));
    let mut providers = ProviderSet::for_tests()
        .with_stub(Arc::clone(&listed))
        .with_stub(Arc::clone(&empty));
    providers.set_order(vec![ASKED_AS, ProviderId::TestB]);
    let state = state_providing(NOWHERE, decided(true), providers);
    let descriptor = registry::descriptors()
        .find(|d| d.addressing == Addressing::ByOwnListing)
        .expect("one");
    let second = ListingSource::new(Arc::clone(&state), descriptor, ProviderId::TestB);
    let said = resolve(
        &second,
        &cx(RequestClass::ViewerPlay, SiteAccess::Open),
        "1",
    )
    .await;
    assert!(said.is_err(), "{said:?}");
    assert_eq!(listed.asked(), [], "another source's site was asked");
    assert!(!empty.asked().is_empty());
}

#[test]
fn the_question_put_to_the_released_check_is_the_shows_own() {
    let show = ShowQuery {
        aliases: vec!["Another Name".to_string()],
        year: Some(1998),
        subtype: Some("TV".to_string()),
        ..show()
    };
    let asked = question(&OPEN, &show, Audio::Dub, Ceiling::Count(2));
    assert_eq!(asked.title, "A Show");
    assert_eq!(asked.mode, "dub");
    assert_eq!(asked.alt_titles, ["Another Name"]);
    assert_eq!(asked.episode_count, Some(2));
    assert_eq!(asked.year, Some(1998));
    assert_eq!(asked.subtype.as_deref(), Some("TV"));
    assert_eq!(asked.kitsu_id.as_deref(), Some("7"));
    assert_eq!(asked.status.as_deref(), Some("finished"));
    assert!(!asked.background);
    assert!(!asked.bypass_cache);

    // A card's check is paced behind a viewer, and only a viewer's
    // ask to check again passes the kept row by.
    let by = |class| {
        question(
            &cx(class, SiteAccess::Open),
            &show,
            Audio::Sub,
            Ceiling::Unknown,
        )
    };
    assert!(by(RequestClass::CardCheck).background);
    assert!(!by(RequestClass::CardCheck).bypass_cache);
    assert!(by(RequestClass::Recheck).bypass_cache);
    assert!(!by(RequestClass::Recheck).background);
    assert!(!by(RequestClass::ViewerPlay).background);

    // How long the check keeps its answer follows the ceiling, for a
    // show handed over with no word on whether it is airing.
    let status = |ceiling| question(&OPEN, &show, Audio::Sub, ceiling).status;
    assert_eq!(status(Ceiling::Hint(1)).as_deref(), Some("current"));
    assert_eq!(status(Ceiling::Unknown), None);
}

#[test]
fn how_long_the_check_keeps_its_answer_follows_kitsus_word_on_the_show() {
    // The released check holds a "no" for a show that has not begun
    // until it does, and tells such a show by Kitsu's own word. The
    // ceiling cannot say it: a show not yet on air and a show on air
    // with no hint both come with none.
    let asked = |status: &str, ceiling| {
        let show = ShowQuery {
            status: Some(status.to_string()),
            ..show()
        };
        question(&OPEN, &show, Audio::Sub, ceiling).status
    };
    for written in ["upcoming", "unreleased", "tba", "current", "finished"] {
        assert_eq!(asked(written, Ceiling::Unknown).as_deref(), Some(written));
    }
    // Kitsu's word stands over what the ceiling would suggest.
    assert_eq!(
        asked("current", Ceiling::Count(12)).as_deref(),
        Some("current")
    );
}

fn answer(available: bool, count: Option<u32>) -> AvailabilityResponse {
    AvailabilityResponse {
        available,
        episode_count: count,
        extra_episodes: Vec::new(),
        episode_count_approximate: false,
        gate_refused: false,
        unsettled: None,
        provider: Some(ASKED_AS),
        versions: Vec::new(),
    }
}

#[test]
fn an_answer_of_the_released_check_is_read_as_this_sources_word() {
    use crate::commands::play_native_versions::VersionInfo;
    let listed = AvailabilityResponse {
        extra_episodes: vec!["7.5".to_string()],
        versions: vec![
            VersionInfo {
                kind: VersionKind::Standard,
                show_key: "key-of-the-standard-copy".to_string(),
                has_mode: Some(true),
            },
            VersionInfo {
                kind: VersionKind::Uncensored,
                show_key: "key-of-the-other-copy".to_string(),
                has_mode: None,
            },
        ],
        ..answer(true, Some(12))
    };
    assert_eq!(
        reading(&listed, ASKED_AS),
        Ok(Survey {
            reach: Some(12),
            extras: vec!["7.5".to_string()],
            versions: vec![
                Version {
                    label: "standard".to_string(),
                    key: "key-of-the-standard-copy".to_string(),
                    in_audio: Some(true),
                },
                Version {
                    label: "uncensored".to_string(),
                    key: "key-of-the-other-copy".to_string(),
                    in_audio: None,
                },
            ],
        })
    );
    // A show found with no count read, or one read off the search
    // hit, is held with its reach unread.
    assert_eq!(
        reading(&answer(true, None), ASKED_AS).map(|s| s.reach),
        Ok(None)
    );
    let approximate = AvailabilityResponse {
        episode_count_approximate: true,
        ..answer(true, Some(13))
    };
    assert_eq!(reading(&approximate, ASKED_AS).map(|s| s.reach), Ok(None));

    assert_eq!(
        reading(&answer(false, None), ASKED_AS),
        Err(Kind::NotCarried)
    );
    assert_eq!(
        reading(
            &AvailabilityResponse::unsettled(UnsettledReason::Refused),
            ASKED_AS
        ),
        Err(Kind::NothingNamed)
    );
    for reason in [
        UnsettledReason::Unanswered,
        UnsettledReason::PastAffinity,
        UnsettledReason::Superseded,
    ] {
        assert_eq!(
            reading(&AvailabilityResponse::unsettled(reason), ASKED_AS),
            Err(Kind::Inconclusive)
        );
    }
    // Another provider's word, and nobody's, are not this source's.
    assert_eq!(
        reading(&answer(true, Some(12)), ProviderId::TestB),
        Err(Kind::Inconclusive)
    );
    let unattributed = AvailabilityResponse {
        provider: None,
        ..answer(false, None)
    };
    assert_eq!(reading(&unattributed, ASKED_AS), Err(Kind::Inconclusive));
}

#[test]
fn a_copys_label_names_the_copy_the_resolver_knows() {
    assert_eq!(kind_named("standard"), Some(VersionKind::Standard));
    assert_eq!(kind_named("uncensored"), Some(VersionKind::Uncensored));
    assert_eq!(kind_named("Uncensored"), None);
    assert_eq!(kind_named(""), None);
}

#[test]
fn a_failed_resolve_is_read_by_what_it_settles() {
    let failed = |error, clean_miss, refused_by_name| {
        failure(NativeError {
            error,
            clean_miss,
            failed_at: None,
            refused_by_name,
        })
    };
    let told =
        |error, clean_miss, refused_by_name| kind(&failed(error, clean_miss, refused_by_name));
    assert_eq!(told(AniError::NoResults, true, false), Kind::NotCarried);
    assert_eq!(told(AniError::NoResults, false, false), Kind::Inconclusive);
    assert_eq!(told(AniError::NoResults, false, true), Kind::NothingNamed);
    assert_eq!(
        told(AniError::EpisodeUnavailable, true, false),
        Kind::NoSuchEpisode
    );
    let down = failed(AniError::Network, false, false);
    assert_eq!(kind(&down), Kind::Unreachable);
    assert!(down.feeds_health(), "{down:?}");
}

#[test]
fn a_failure_that_is_not_the_sites_says_nothing_of_the_source() {
    // The app's gate refusing to send, its cache, its disk and its
    // configuration failing: the site was never heard. A status that
    // answers: the site was heard, and did not fail. Either way
    // nothing is said of the source and nothing counts against its
    // health. That holds for the check and for a resolve alike.
    for own in [
        AniError::GateRefused,
        AniError::Cache,
        AniError::Io,
        AniError::Config,
        AniError::Metadata,
        AniError::InvalidKitsuId,
        AniError::InvalidToken,
        AniError::FfmpegMissing,
        // A download's transfer past its ceiling, which no check and
        // no resolve raises.
        AniError::TransferTimeout,
        // A status that answers about the one thing asked for, or
        // rejects the one request: the site was heard, and the
        // released breaker reads the same statuses as its health.
        AniError::Upstream { status: 404 },
        AniError::Upstream { status: 410 },
        AniError::Upstream { status: 400 },
    ] {
        let checked = unanswered(own.clone());
        assert_eq!(kind(&checked), Kind::Inconclusive, "{own:?}");
        assert!(!checked.feeds_health(), "{own:?}");
        let resolved = failure(NativeError {
            error: own.clone(),
            clean_miss: false,
            failed_at: None,
            refused_by_name: false,
        });
        assert_eq!(kind(&resolved), Kind::Inconclusive, "{own:?}");
    }
    // A site that did not answer, or answered as one refusing does,
    // is the source's own failure.
    for theirs in [
        AniError::Network,
        AniError::DnsFailed {
            host: "a.host".to_string(),
        },
        AniError::Timeout,
        AniError::Upstream { status: 503 },
        AniError::Upstream { status: 403 },
        AniError::Upstream { status: 429 },
        AniError::RateLimited {
            retry_after_secs: None,
            refused_by: None,
        },
        AniError::ParseFailed {
            detail: "a page that is not the list".to_string(),
        },
        AniError::StreamServerFailed {
            stage: "servers",
            host: None,
        },
    ] {
        let checked = unanswered(theirs.clone());
        assert_eq!(kind(&checked), Kind::Unreachable, "{theirs:?}");
        assert!(checked.feeds_health(), "{theirs:?}");
    }
}

/// Every row the released check has kept.
fn kept_rows(state: &AppState) -> Vec<String> {
    crate::cache::meta_cache_entries_prefix(&state.cache_pool, "availability:")
        .expect("rows")
        .into_iter()
        .map(|(key, _)| key)
        .collect()
}

#[tokio::test]
async fn a_show_with_no_kitsu_entry_is_asked_about_and_nothing_is_kept_under_no_id() {
    // A question that names no Kitsu entry is still answered, as the
    // released check answers it: found by its titles, and not kept,
    // since a row is kept by the entry's id.
    let table = site();
    let state = state(&table);
    let source = source(&state);
    let unnamed = ShowQuery {
        kitsu_id: String::new(),
        ..show()
    };
    assert_eq!(
        question(&OPEN, &unnamed, Audio::Sub, Ceiling::Unknown).kitsu_id,
        None
    );
    assert_eq!(
        told(
            source
                .survey(&OPEN, &unnamed, Audio::Sub, Ceiling::Count(2))
                .await
        ),
        Ok(two_episodes())
    );
    assert_eq!(
        told(
            source
                .survey(&CLOSED, &unnamed, Audio::Sub, Ceiling::Count(2))
                .await
        ),
        Err(Kind::Inconclusive)
    );
    source
        .resolve(
            &cx(RequestClass::ViewerPlay, SiteAccess::Open),
            &unnamed,
            &episode("1"),
        )
        .await
        .expect("episode 1 plays");
    assert_eq!(kept_rows(&state), Vec::<String>::new());

    // With an id, both keep their row.
    survey(&source, &OPEN, Audio::Sub).await.expect("listed");
    assert_eq!(kept_rows(&state), [cache_key("7", "sub")]);
}
