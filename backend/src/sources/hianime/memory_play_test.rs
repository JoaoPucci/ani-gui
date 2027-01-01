//! What hianime taught plays without hianime: a remembered copy or
//! extra is played at the address its rows named, through the readers
//! of the site asked by number the address is on, with no request to
//! hianime's site. An address that answers gone is forgotten; one that
//! fails otherwise is kept.

use std::sync::{Arc, Mutex};

use super::memory;
use crate::app::AppState;
use crate::commands::listing_picked::{CopyRead, Picked};
use crate::commands::play_native_versions::VersionKind;
use crate::error::AniError;
use crate::offer::mode::{decided, on_in};
use crate::offer::testing::{state_providing, NOWHERE};
use crate::provider_set::ProviderSet;
use crate::scraper::direct::{Stage, Staged};
use crate::scraper::embed_hosts::servers::ServerEmbed;
use crate::scraper::provider::{EpisodeRef, ProviderId, ResolvedStream};
use crate::scraper::table_provider::TableProvider;
use crate::scratch::Scratch;
use crate::sources::by_number::site::Pages;
use crate::sources::registry::memory::testing::{page_on, standing_in};
use crate::sources::{
    registry, Audio, Budget, Captions, Cx, EpisodeAsk, Filing, RequestClass, ShowQuery, SiteAccess,
    SourceError, SourceId,
};

const KITSU: &str = "4471";
const STANDARD: &str = "hianime:a-show-1";
const UNCENSORED: &str = "hianime:a-show-uncensored-2";
/// The standard copy's first episode, at the numbered address on the
/// second site asked by number.
fn numbered_1() -> String {
    page_on(1, "stream/mal/9/1/sub")
}

/// The appended recap at row 13, at the numbered address by its row.
fn numbered_13() -> String {
    page_on(1, "stream/mal/9/13/sub")
}

/// The uncensored copy's first episode, at an address of the first
/// site asked by number that names no MyAnimeList number.
fn copy_1() -> String {
    page_on(0, "stream/s-2/5001/sub")
}

/// What a stood-in site answers for one address.
#[derive(Clone, Copy)]
enum Says {
    Plays,
    Gone,
    Fails,
    /// Never answers.
    Hangs,
    /// Fails after the time given.
    FailsAfter(std::time::Duration),
    /// Plays after the time given.
    PlaysAfter(std::time::Duration),
    /// Plays, with subtitles in the languages given.
    PlaysIn(&'static [&'static str]),
}

/// The sites asked by number, stood in by address, logging what they
/// were asked.
#[derive(Default)]
struct Addresses {
    says: Vec<(String, Says)>,
    asked: Mutex<Vec<String>>,
    /// A history row removed while an address is asked, in the state
    /// it is removed from.
    removing: Mutex<Option<(std::sync::Weak<AppState>, String)>>,
    /// The `Referer` each address was asked with.
    referers: Mutex<Vec<String>>,
    /// A read of hianime's listing that lands while an address is
    /// asked.
    learning: Mutex<Option<Box<dyn FnOnce() + Send>>>,
}

impl Addresses {
    fn says(mut self, url: &str, says: Says) -> Self {
        self.says.push((url.to_string(), says));
        self
    }

    fn asked(&self) -> Vec<String> {
        self.asked.lock().expect("log").clone()
    }
}

/// How long every stream a stood-in site measures plays.
const LENGTH: f64 = 1_420.0;

fn master_of(url: &str) -> String {
    format!("{url}/master.m3u8")
}

#[async_trait::async_trait]
impl Pages for Addresses {
    async fn has(&self, _: u32, _: u32, _: Audio) -> Result<bool, AniError> {
        panic!("a remembered play asks no numbered question")
    }

    async fn resolve(
        &self,
        _: u32,
        _: u32,
        _: Audio,
        _: &str,
    ) -> Result<Option<ResolvedStream>, Staged> {
        panic!("a remembered play asks no numbered question")
    }

    async fn length(&self, stream: &ResolvedStream) -> Option<f64> {
        self.asked
            .lock()
            .expect("log")
            .push(format!("length of {}", stream.url));
        Some(LENGTH)
    }

    async fn resolve_at(
        &self,
        url: &str,
        _quality: &str,
        listed_by: &str,
    ) -> Result<Option<ResolvedStream>, Staged> {
        self.asked.lock().expect("log").push(url.to_string());
        self.referers
            .lock()
            .expect("log")
            .push(listed_by.to_string());
        let learning = self.learning.lock().expect("hook").take();
        if let Some(learn) = learning {
            learn();
        }
        let removing = self.removing.lock().expect("hook").take();
        if let Some((state, row)) = removing {
            let state = state.upgrade().expect("the state");
            assert!(crate::commands::history::history_delete(&state, &row).expect("removed"));
        }
        match self.says.iter().find(|(at, _)| at == url).map(|(_, s)| *s) {
            Some(Says::Plays) => Ok(Some(ResolvedStream {
                url: master_of(url),
                referer: None,
                subtitles: Vec::new(),
                read_from: Default::default(),
                separate_audio: false,
            })),
            Some(Says::PlaysIn(langs)) => Ok(Some(ResolvedStream {
                url: master_of(url),
                referer: None,
                subtitles: langs
                    .iter()
                    .map(|lang| crate::scraper::provider::SubtitleTrack {
                        lang: (*lang).to_string(),
                        label: (*lang).to_string(),
                        default: false,
                        url: format!("{url}/{lang}.vtt"),
                    })
                    .collect(),
                read_from: Default::default(),
                separate_audio: false,
            })),
            Some(Says::Gone) => Ok(None),
            Some(Says::Hangs) => std::future::pending().await,
            Some(Says::PlaysAfter(wait)) => {
                tokio::time::sleep(wait).await;
                Ok(Some(ResolvedStream {
                    url: master_of(url),
                    referer: None,
                    subtitles: Vec::new(),
                    read_from: Default::default(),
                    separate_audio: false,
                }))
            }
            Some(Says::FailsAfter(wait)) => {
                tokio::time::sleep(wait).await;
                Err(Staged {
                    stage: Stage::Page,
                    error: AniError::Upstream { status: 503 },
                })
            }
            Some(Says::Fails) => Err(Staged {
                stage: Stage::Page,
                error: AniError::Upstream { status: 503 },
            }),
            None => Err(Staged {
                stage: Stage::Page,
                error: AniError::Network,
            }),
        }
    }
}

struct Stood {
    state: Scratch<Arc<AppState>>,
    hianime: Arc<TableProvider>,
    sites: Arc<Addresses>,
}

/// hianime stood in by a table that answers nothing, and both numbered
/// hosts by `sites`, with the switch on.
fn stood(sites: Addresses) -> Stood {
    stood_at(sites, None)
}

/// [`stood`], hianime's client pointed at `origin` when one is given.
fn stood_at(sites: Addresses, origin: Option<&str>) -> Stood {
    stood_with(sites, origin, TableProvider::new())
}

/// [`stood_at`], hianime stood in by `table`.
fn stood_with(sites: Addresses, origin: Option<&str>, table: TableProvider) -> Stood {
    let hianime = Arc::new(table.answering_as(ProviderId::Hianime));
    let sites = Arc::new(sites);
    let mut set = ProviderSet::listing(vec![ProviderId::Hianime]).with_stub(Arc::clone(&hianime));
    if let Some(origin) = origin {
        set.set_origin(ProviderId::Hianime, origin);
    }
    let state = state_providing(
        NOWHERE,
        decided(true),
        standing_in(set, &(Arc::clone(&sites) as Arc<dyn Pages>)),
    );
    Stood {
        state,
        hianime,
        sites,
    }
}

fn row(id: u64, number: u32, tag: Option<&str>) -> EpisodeRef {
    EpisodeRef {
        id,
        number,
        number2: tag.map(str::to_string),
        former_tag: None,
        title: None,
    }
}

/// Twelve episodes, ids `base` + row.
fn twelve(base: u64) -> Vec<EpisodeRef> {
    (1..=12)
        .map(|n| row(base + u64::from(n), n, None))
        .collect()
}

/// Twelve episodes with a recap tagged `6.5` at row 7, the episodes
/// after it one row later than their number.
fn recap_mid_season() -> Vec<EpisodeRef> {
    recap_mid_season_from(100)
}

/// [`recap_mid_season`], ids `base` + row.
fn recap_mid_season_from(base: u64) -> Vec<EpisodeRef> {
    let mut rows: Vec<EpisodeRef> = (1..=6).map(|n| row(base + u64::from(n), n, None)).collect();
    rows.push(row(base + 7, 7, Some("6.5")));
    rows.extend((7..=12).map(|n| row(base + 1 + u64::from(n), n + 1, Some(&n.to_string()))));
    rows
}

fn server(url: &str) -> ServerEmbed {
    server_in(url, "sub")
}

fn server_in(url: &str, mode: &str) -> ServerEmbed {
    ServerEmbed {
        mode: mode.to_string(),
        name: "HD-1".to_string(),
        embed_url: url.to_string(),
    }
}

/// What a check taught: two copies of twelve episodes and an appended
/// `12.5`, with the rows of each copy's first episode.
async fn taught(state: &Arc<AppState>, standard: &[EpisodeRef]) {
    taught_with(
        state,
        standard,
        vec![
            (101, vec![server(&numbered_1())]),
            (201, vec![server(&copy_1())]),
        ],
        false,
    )
    .await;
}

/// What a read taught: the standard copy `standard` and an uncensored
/// copy of twelve episodes, with `rows` read, left unread past the
/// count when `unread_past`.
async fn taught_with(
    state: &Arc<AppState>,
    standard: &[EpisodeRef],
    rows: Vec<(u64, Vec<ServerEmbed>)>,
    unread_past: bool,
) {
    taught_copies(state, standard, &twelve(200), rows, unread_past).await;
}

/// What a read taught: the standard copy `standard` and the uncensored
/// copy `uncensored`, as [`taught_with`].
async fn taught_copies(
    state: &Arc<AppState>,
    standard: &[EpisodeRef],
    uncensored: &[EpisodeRef],
    rows: Vec<(u64, Vec<ServerEmbed>)>,
    unread_past: bool,
) {
    taught_apart(
        state,
        (standard, unread_past),
        (uncensored, unread_past),
        rows,
    )
    .await;
}

/// What a read taught: the standard and the uncensored copy, each with
/// whether its rows past the count were left unread.
async fn taught_apart(
    state: &Arc<AppState>,
    (standard, standard_unread): (&[EpisodeRef], bool),
    (uncensored, uncensored_unread): (&[EpisodeRef], bool),
    rows: Vec<(u64, Vec<ServerEmbed>)>,
) {
    memory::learn(
        &state.cache_pool,
        on_in(state).await,
        KITSU,
        &Picked {
            provider: ProviderId::Hianime,
            copies: vec![
                CopyRead {
                    kind: Some(VersionKind::Standard),
                    key: STANDARD.to_string(),
                    title: "A Show",
                    episodes: standard,
                    unread_past: standard_unread.then_some(12),
                },
                CopyRead {
                    kind: Some(VersionKind::Uncensored),
                    key: UNCENSORED.to_string(),
                    title: "A Show (Uncensored)",
                    episodes: uncensored,
                    unread_past: uncensored_unread.then_some(12),
                },
            ],
            unread_past: (standard_unread || uncensored_unread).then_some(12),
            rows,
        },
        None,
    );
}

async fn taught_with_an_appended_recap(state: &Arc<AppState>) {
    let mut standard = twelve(100);
    standard.push(row(113, 13, Some("12.5")));
    taught(state, &standard).await;
}

fn show() -> ShowQuery {
    ShowQuery {
        kitsu_id: KITSU.to_string(),
        title: "A Show".to_string(),
        aliases: Vec::new(),
        mal_id: Some(9),
        episode_count: Some(12),
        year: None,
        subtype: None,
        status: None,
        filing: Filing::Unread,
        episodes: Vec::new(),
    }
}

fn ask(episode: &str, version: Option<&str>) -> EpisodeAsk {
    EpisodeAsk {
        episode: episode.to_string(),
        audio: Audio::Sub,
        quality: "best".to_string(),
        version: version.map(str::to_string),
        captions: Captions::default(),
        budget: Budget::default(),
    }
}

const CLOSED: Cx = Cx {
    class: RequestClass::ViewerPlay,
    site: SiteAccess::Closed,
};

const OPEN: Cx = Cx {
    class: RequestClass::ViewerPlay,
    site: SiteAccess::Open,
};

async fn played(
    stood: &Stood,
    cx: &Cx,
    episode: &str,
    version: Option<&str>,
) -> Result<crate::sources::Served, SourceError> {
    registry::source(SourceId::Hianime, &stood.state)
        .expect("hianime")
        .resolve(cx, &show(), &ask(episode, version))
        .await
}

#[tokio::test]
async fn a_remembered_copy_plays_with_hianime_closed_and_asks_hianime_nothing() {
    let stood = stood(Addresses::default().says(&copy_1(), Says::Plays));
    taught_with_an_appended_recap(&stood.state).await;
    let served = played(&stood, &CLOSED, "1", Some("uncensored"))
        .await
        .expect("served from memory");
    assert_eq!(served.stream.url, master_of(&copy_1()));
    let listed = served.listed.expect("the row hianime listed");
    assert_eq!(listed.title, "A Show (Uncensored)");
    assert_eq!(listed.episode, "1");
    assert_eq!(listed.copy, Some(VersionKind::Uncensored));
    assert!(
        stood.hianime.asked().is_empty(),
        "{:?}",
        stood.hianime.asked()
    );
    assert_eq!(stood.sites.asked(), [copy_1()]);
}

#[tokio::test]
async fn each_copy_is_served_under_its_own_title() {
    // The released download files a copy's episodes under the title
    // of the copy that plays: a standard episode never stands in for
    // an uncensored one, whichever copy the last read picked.
    let stood = stood(
        Addresses::default()
            .says(&copy_1(), Says::Plays)
            .says(&numbered_1(), Says::Plays),
    );
    taught_with_an_appended_recap(&stood.state).await;
    for (version, title) in [
        (Some("uncensored"), "A Show (Uncensored)"),
        (Some("standard"), "A Show"),
        (None, "A Show"),
    ] {
        let served = played(&stood, &CLOSED, "1", version)
            .await
            .expect("served from memory");
        assert_eq!(served.listed.expect("listed").title, title, "{version:?}");
    }
}

#[tokio::test]
async fn an_appended_extra_plays_at_the_numbered_address_by_its_row() {
    let stood = stood(Addresses::default().says(&numbered_13(), Says::Plays));
    taught_with_an_appended_recap(&stood.state).await;
    let served = played(&stood, &CLOSED, "12.5", None)
        .await
        .expect("served from memory");
    assert_eq!(served.stream.url, master_of(&numbered_13()));
    assert_eq!(served.listed.expect("listed").episode, "12.5");
    assert!(stood.hianime.asked().is_empty());
    assert_eq!(stood.sites.asked(), [numbered_13()]);
}

#[tokio::test]
async fn an_extra_listed_mid_season_is_not_guessed_while_the_numbering_is_unconfirmed() {
    let stood = stood(Addresses::default().says(&numbered_13(), Says::Plays));
    taught(&stood.state, &recap_mid_season()).await;
    let failed = played(&stood, &CLOSED, "6.5", None).await;
    assert!(
        matches!(failed, Err(SourceError::Inconclusive)),
        "{failed:?}"
    );
    assert!(stood.sites.asked().is_empty());
}

#[tokio::test]
async fn a_copy_played_from_memory_stamps_its_numbering_as_the_released_play_does() {
    // The released play stamps the numbering of the copy it played,
    // for a show with none yet: a history row from before rows
    // recorded the app's own number reads through it. The uncensored
    // copy here continues an earlier entry, its rows numbered 13 on.
    let stood = stood(Addresses::default().says(&copy_1(), Says::Plays));
    let continued: Vec<EpisodeRef> = (1..=12)
        .map(|n| row(200 + u64::from(n), 12 + n, None))
        .collect();
    taught_copies(
        &stood.state,
        &twelve(100),
        &continued,
        vec![(201, vec![server(&copy_1())])],
        false,
    )
    .await;
    assert!(!crate::commands::numbering_offset::has(
        &stood.state,
        UNCENSORED
    ));
    played(&stood, &CLOSED, "1", Some("uncensored"))
        .await
        .expect("served from memory");
    assert!(crate::commands::numbering_offset::has(
        &stood.state,
        UNCENSORED
    ));
    assert_eq!(
        crate::commands::numbering_offset::get(&stood.state, UNCENSORED),
        12
    );
    // A stamp already there is the one its rows were written under.
    crate::commands::numbering_offset::put(&stood.state, UNCENSORED, 3);
    played(&stood, &CLOSED, "1", Some("uncensored"))
        .await
        .expect("served from memory");
    assert_eq!(
        crate::commands::numbering_offset::get(&stood.state, UNCENSORED),
        3
    );
}

#[tokio::test]
async fn a_show_removed_from_history_while_its_play_from_memory_is_out_is_not_stamped() {
    // The removal takes the show's numbering with its row; a play
    // still out when it lands writes none of it back.
    let stood = stood(Addresses::default().says(&copy_1(), Says::Plays));
    taught_with_an_appended_recap(&stood.state).await;
    crate::history::upsert_and_write(
        &stood.state.history_path,
        crate::history::HistoryEntry {
            ep_no: "1".into(),
            id: UNCENSORED.into(),
            title: "A Show".into(),
            watched_at: None,
            kitsu_id: Some(KITSU.to_string()),
            own_number: false,
        },
    )
    .expect("a row from before");
    *stood.sites.removing.lock().expect("hook") =
        Some((Arc::downgrade(&stood.state), UNCENSORED.to_string()));
    played(&stood, &CLOSED, "1", Some("uncensored"))
        .await
        .expect("served from memory");
    assert!(!crate::commands::numbering_offset::has(
        &stood.state,
        UNCENSORED
    ));
}

#[tokio::test]
async fn every_remembered_address_is_asked_as_hianimes_own_play_asks_its_rows() {
    // The released play asks a page hianime's rows name with the origin
    // hianime's client is pointed at as `Referer`; so does the memory,
    // for the rows it kept and for the addresses it guesses from them.
    for (origin, referer) in [
        (
            Some("https://hianime.invalid"),
            "https://hianime.invalid/".to_string(),
        ),
        (None, format!("{}/", crate::scraper::hianime::HIANIME_BASE)),
    ] {
        let stood = stood_at(
            Addresses::default()
                .says(&copy_1(), Says::Plays)
                .says(&numbered_13(), Says::Plays),
            origin,
        );
        taught_with_an_appended_recap(&stood.state).await;
        played(&stood, &CLOSED, "1", Some("uncensored"))
            .await
            .expect("its own row");
        played(&stood, &CLOSED, "12.5", None)
            .await
            .expect("guessed by its row");
        assert_eq!(stood.sites.asked(), [copy_1(), numbered_13()]);
        let referers = stood.sites.referers.lock().expect("log").clone();
        assert_eq!(referers, [referer.clone(), referer], "{origin:?}");
    }
}

#[tokio::test]
async fn an_address_that_answers_gone_is_forgotten() {
    let stood = stood(Addresses::default().says(&copy_1(), Says::Gone));
    taught_with_an_appended_recap(&stood.state).await;
    let failed = played(&stood, &CLOSED, "1", Some("uncensored")).await;
    assert!(
        matches!(failed, Err(SourceError::Inconclusive)),
        "{failed:?}"
    );
    assert_eq!(
        memory::episode(&stood.state.cache_pool, KITSU, UNCENSORED, "1"),
        None
    );
    // An extra whose guessed address is gone leaves the listing.
    let stood = self::stood(Addresses::default().says(&numbered_13(), Says::Gone));
    taught_with_an_appended_recap(&stood.state).await;
    let failed = played(&stood, &CLOSED, "12.5", None).await;
    assert!(
        matches!(failed, Err(SourceError::Inconclusive)),
        "{failed:?}"
    );
    let kept = memory::listing(&stood.state.cache_pool, KITSU).expect("kept");
    assert!(kept.copy(None).expect("numbered").extras.is_empty());
}

#[tokio::test]
async fn an_address_that_fails_otherwise_is_kept() {
    // A server error, and a site that does not answer at all.
    for sites in [
        Addresses::default().says(&copy_1(), Says::Fails),
        Addresses::default(),
    ] {
        let stood = stood(sites);
        taught_with_an_appended_recap(&stood.state).await;
        let failed = played(&stood, &CLOSED, "1", Some("uncensored")).await;
        assert!(
            matches!(failed, Err(SourceError::Inconclusive)),
            "{failed:?}"
        );
        assert!(memory::episode(&stood.state.cache_pool, KITSU, UNCENSORED, "1").is_some());
    }
}

#[tokio::test]
async fn with_nothing_remembered_a_closed_play_asks_nobody() {
    let stood = stood(Addresses::default().says(&copy_1(), Says::Plays));
    let failed = played(&stood, &CLOSED, "1", Some("uncensored")).await;
    assert!(
        matches!(failed, Err(SourceError::Inconclusive)),
        "{failed:?}"
    );
    assert!(stood.sites.asked().is_empty());
    assert!(stood.hianime.asked().is_empty());
}

#[tokio::test]
async fn switched_off_what_hianime_taught_is_hidden() {
    let stood = stood(Addresses::default().says(&copy_1(), Says::Plays));
    taught_with_an_appended_recap(&stood.state).await;
    let mut config = crate::config::read_config(&stood.state.config_path).unwrap_or_default();
    config.sources_off = vec!["hianime".to_string()];
    crate::config::write_config(&stood.state.config_path, &config).expect("written");
    let failed = played(&stood, &CLOSED, "1", Some("uncensored")).await;
    assert!(
        matches!(failed, Err(SourceError::Inconclusive)),
        "{failed:?}"
    );
    assert!(stood.sites.asked().is_empty());
    // Hidden, not forgotten.
    assert!(memory::listing(&stood.state.cache_pool, KITSU).is_some());
}

/// The versions the memory was keyed under before it was stamped with
/// the picker: what a build of that time kept is under these.
const KEPT_BEFORE_THE_STAMP: [(&str, &str); 2] = [
    (crate::cache::families::SOURCE_MEMORY, "source-memory:v1:"),
    (
        crate::cache::families::SOURCE_MEMORY_ROWS,
        "source-memory-rows:v1:",
    ),
];

/// Move what `state`'s memory holds to the keys a build kept it under
/// before the memory was stamped with the picker, as that build left it.
fn as_kept_before_the_stamp(state: &AppState) {
    let pool = &state.cache_pool;
    for (family, before) in KEPT_BEFORE_THE_STAMP {
        let rows = crate::cache::meta_cache_entries_prefix(pool, family).expect("read");
        for (key, body) in rows {
            let rest = key.strip_prefix(family).expect("a row of the family");
            crate::cache::meta_cache_delete(pool, &key).expect("deleted");
            crate::cache::meta_cache_put(pool, &format!("{before}{rest}"), &body, u64::MAX)
                .expect("kept");
        }
    }
}

#[tokio::test]
async fn a_listing_kept_before_the_picker_changed_is_not_played() {
    // The picker after 0.19.0 reads a kanji number glued to a digit as
    // no number ("Show 2八号" is not "Show 28号"), so it refuses
    // listings the picker before took. A read that picks nothing
    // teaches the memory nothing, so a listing the picker before taught
    // stood until the show left the history: played whenever hianime
    // cannot be asked, and with hianime open for a copy, an extra or an
    // episode past the count. Keyed with the picker, it is not read.
    let stood = stood(Addresses::default().says(&copy_1(), Says::Plays));
    taught_with_an_appended_recap(&stood.state).await;
    as_kept_before_the_stamp(&stood.state);
    let failed = played(&stood, &CLOSED, "1", Some("uncensored")).await;
    assert!(
        matches!(failed, Err(SourceError::Inconclusive)),
        "{failed:?}"
    );
    assert!(stood.sites.asked().is_empty(), "{:?}", stood.sites.asked());
    assert!(memory::listing(&stood.state.cache_pool, KITSU).is_none());
    assert!(memory::episode(&stood.state.cache_pool, KITSU, UNCENSORED, "1").is_none());
}

#[tokio::test]
async fn an_extra_is_played_from_memory_before_hianime_is_asked() {
    let stood = stood(Addresses::default().says(&numbered_13(), Says::Plays));
    taught_with_an_appended_recap(&stood.state).await;
    let served = played(&stood, &OPEN, "12.5", None)
        .await
        .expect("served from memory");
    assert_eq!(served.stream.url, master_of(&numbered_13()));
    assert!(
        stood.hianime.asked().is_empty(),
        "{:?}",
        stood.hianime.asked()
    );
}

fn kept(stood: &Stood) -> crate::sources::KeptPlayable {
    registry::source(SourceId::Hianime, &stood.state)
        .expect("hianime")
        .kept_playable(&show(), Audio::Sub)
}

#[tokio::test]
async fn what_can_be_played_from_memory_is_said_without_asking_anybody() {
    let stood = stood(Addresses::default());
    taught_with_an_appended_recap(&stood.state).await;
    let kept = kept(&stood);
    assert_eq!(kept.extras, ["12.5"]);
    let copies: Vec<(&str, &str, Option<bool>)> = kept
        .versions
        .iter()
        .map(|v| (v.label.as_str(), v.key.as_str(), v.in_audio))
        .collect();
    assert_eq!(
        copies,
        [
            ("standard", STANDARD, Some(true)),
            ("uncensored", UNCENSORED, Some(true)),
        ]
    );
    assert!(stood.sites.asked().is_empty());
    assert!(stood.hianime.asked().is_empty());
    // Nothing remembered in the other audio plays in it.
    let dub = registry::source(SourceId::Hianime, &stood.state)
        .expect("hianime")
        .kept_playable(&show(), Audio::Dub);
    assert_eq!(dub, crate::sources::KeptPlayable::default());
}

#[tokio::test]
async fn an_extra_that_cannot_be_played_from_memory_is_not_said() {
    let stood = stood(Addresses::default());
    taught(&stood.state, &recap_mid_season()).await;
    assert!(kept(&stood).extras.is_empty());
}

#[tokio::test]
async fn switched_off_nothing_is_said() {
    let stood = stood(Addresses::default());
    taught_with_an_appended_recap(&stood.state).await;
    let mut config = crate::config::read_config(&stood.state.config_path).unwrap_or_default();
    config.sources_off = vec!["hianime".to_string()];
    crate::config::write_config(&stood.state.config_path, &config).expect("written");
    assert_eq!(kept(&stood), crate::sources::KeptPlayable::default());
}

/// A page on a host no source asked by number reads.
const ELSEWHERE: &str = "https://elsewhere.invalid/e/5001";

#[tokio::test]
async fn rows_no_site_asked_by_number_reads_offer_nothing() {
    let stood = stood(Addresses::default());
    let mut standard = twelve(100);
    standard.push(row(113, 13, Some("12.5")));
    taught_with(
        &stood.state,
        &standard,
        vec![
            (101, vec![server(&numbered_1())]),
            (113, vec![server(ELSEWHERE)]),
            (201, vec![server(ELSEWHERE)]),
        ],
        false,
    )
    .await;
    let kept = kept(&stood);
    // The recap plays at the numbered address by its row; the copy
    // whose only rows are elsewhere does not play at all.
    assert_eq!(kept.extras, ["12.5"]);
    assert!(kept.versions.is_empty(), "{:?}", kept.versions);
}

#[tokio::test]
async fn an_extra_whose_only_rows_are_elsewhere_is_not_said() {
    let stood = stood(Addresses::default());
    taught_with(
        &stood.state,
        &recap_mid_season(),
        vec![(107, vec![server(ELSEWHERE)])],
        false,
    )
    .await;
    assert!(kept(&stood).extras.is_empty());
}

/// Twelve episodes with a recap at 6.5 between 6 and 7, and a recap
/// appended at 12.5.
fn recaps_mid_season_and_appended() -> Vec<EpisodeRef> {
    let mut standard = recap_mid_season();
    standard.push(row(114, 14, Some("12.5")));
    standard
}

/// Episode 7, at row 8, read with a row naming the numbered address
/// `numbered`.
fn seventh_naming(numbered: u32) -> (u64, Vec<ServerEmbed>) {
    (
        108,
        vec![server(&page_on(1, &format!("stream/mal/9/{numbered}/sub")))],
    )
}

#[tokio::test]
async fn an_appended_extra_is_not_guessed_by_its_row_past_a_numbering_that_skips_a_recap() {
    for rows in [
        // Nothing read past the recap yet.
        vec![(101, vec![server(&numbered_1())])],
        // The numbered address skips the recap: episode 7 at /7.
        vec![(101, vec![server(&numbered_1())]), seventh_naming(7)],
    ] {
        let at_its_row = page_on(1, "stream/mal/9/14/sub");
        let stood = stood(Addresses::default().says(&at_its_row, Says::Plays));
        taught_with(&stood.state, &recaps_mid_season_and_appended(), rows, false).await;
        let failed = played(&stood, &CLOSED, "12.5", None).await;
        assert!(
            matches!(failed, Err(SourceError::Inconclusive)),
            "{failed:?}"
        );
        assert!(stood.sites.asked().is_empty(), "{:?}", stood.sites.asked());
        assert!(kept(&stood).extras.is_empty());
    }
}

#[tokio::test]
async fn a_recap_mid_season_plays_by_its_row_once_the_numbering_counts_it() {
    let at_its_row = page_on(1, "stream/mal/9/7/sub");
    let stood = stood(Addresses::default().says(&at_its_row, Says::Plays));
    taught_with(
        &stood.state,
        &recap_mid_season(),
        vec![(101, vec![server(&numbered_1())]), seventh_naming(8)],
        false,
    )
    .await;
    assert_eq!(kept(&stood).extras, ["6.5"]);
    let served = played(&stood, &CLOSED, "6.5", None)
        .await
        .expect("served from memory");
    assert_eq!(served.stream.url, master_of(&at_its_row));
    assert!(stood.hianime.asked().is_empty());
}

#[tokio::test]
async fn a_numbering_one_audio_shows_counting_a_recap_is_not_taken_for_another() {
    // Episode 7, at row 8, names its sub address by its row and its dub
    // address by its own number. The sub numbered address counts the
    // recap as an episode; the dub one does not, so its address at the
    // recap's row is episode 7 and is never guessed for the recap.
    let sub_at_row = page_on(1, "stream/mal/9/7/sub");
    let dub_seventh = page_on(1, "stream/mal/9/7/dub");
    let stood = stood(
        Addresses::default()
            .says(&sub_at_row, Says::Plays)
            .says(&dub_seventh, Says::Plays),
    );
    taught_with(
        &stood.state,
        &recap_mid_season(),
        vec![
            (
                101,
                vec![
                    server(&numbered_1()),
                    server_in(&page_on(1, "stream/mal/9/1/dub"), "dub"),
                ],
            ),
            (
                108,
                vec![
                    server(&page_on(1, "stream/mal/9/8/sub")),
                    server_in(&dub_seventh, "dub"),
                ],
            ),
        ],
        false,
    )
    .await;
    let source = registry::source(SourceId::Hianime, &stood.state).expect("hianime");
    assert_eq!(
        source.kept_playable(&show(), Audio::Dub).extras,
        Vec::<String>::new()
    );
    let dub = EpisodeAsk {
        audio: Audio::Dub,
        ..ask("6.5", None)
    };
    let failed = source.resolve(&CLOSED, &show(), &dub).await;
    assert!(
        matches!(failed, Err(SourceError::Inconclusive)),
        "{failed:?}"
    );
    assert!(!stood.sites.asked().contains(&dub_seventh));
    // The sub address is guessed by its row as before.
    assert_eq!(kept(&stood).extras, ["6.5"]);
    let served = played(&stood, &CLOSED, "6.5", None)
        .await
        .expect("served from memory");
    assert_eq!(served.stream.url, master_of(&sub_at_row));
}

#[tokio::test]
async fn another_copys_extra_is_not_guessed_by_the_numbered_copys_numbering() {
    // The standard copy's rows show its numbered address counting its
    // recap as an episode. The uncensored copy lists a recap of its own
    // at row 7, and its first episode names the numbered address by its
    // row: nothing read says how that copy counts past its recap, so
    // row 7 there may be its episode 7, and is not guessed.
    let at_its_row = page_on(1, "stream/mal/9/7/sub");
    let stood = stood(Addresses::default().says(&at_its_row, Says::Plays));
    taught_copies(
        &stood.state,
        &recap_mid_season(),
        &recap_mid_season_from(200),
        vec![
            (101, vec![server(&numbered_1())]),
            seventh_naming(8),
            (201, vec![server(&numbered_1())]),
        ],
        false,
    )
    .await;
    let kept = memory::listing(&stood.state.cache_pool, KITSU).expect("kept");
    assert!(
        matches!(kept.alignment, memory::Alignment::Misaligned { .. }),
        "{:?}",
        kept.alignment
    );
    let failed = played(&stood, &CLOSED, "6.5", Some("uncensored")).await;
    assert!(
        matches!(failed, Err(SourceError::Inconclusive)),
        "{failed:?}"
    );
    assert!(stood.sites.asked().is_empty(), "{:?}", stood.sites.asked());
    // The numbered copy's own recap is guessed as before.
    let served = played(&stood, &CLOSED, "6.5", None)
        .await
        .expect("served from memory");
    assert_eq!(served.stream.url, master_of(&at_its_row));
}

#[tokio::test]
async fn an_episode_past_a_count_no_reading_reached_plays_unverified() {
    let thirteen = page_on(1, "stream/mal/9/13/sub");
    let stood = stood(Addresses::default().says(&thirteen, Says::Plays));
    let mut standard = twelve(100);
    standard.push(row(113, 13, None));
    taught_with(
        &stood.state,
        &standard,
        vec![(113, vec![server(&thirteen)])],
        true,
    )
    .await;
    let served = played(&stood, &CLOSED, "13", None)
        .await
        .expect("served from memory");
    let listed = served.listed.expect("listed");
    assert_eq!(listed.episode, "13");
    assert!(listed.unverified, "past a count no reading reached");
}

#[tokio::test]
async fn an_episode_past_the_count_its_listing_was_read_to_stays_unverified_without_a_count() {
    // The catalogue read that would give the count failed this time:
    // the copy still says how far its listing was read, and an episode
    // past it is still not verified.
    let thirteen = page_on(1, "stream/mal/9/13/sub");
    let stood = stood(Addresses::default().says(&thirteen, Says::Plays));
    let mut standard = twelve(100);
    standard.push(row(113, 13, None));
    taught_with(
        &stood.state,
        &standard,
        vec![(113, vec![server(&thirteen)])],
        true,
    )
    .await;
    let uncounted = ShowQuery {
        episode_count: None,
        ..show()
    };
    let served = registry::source(SourceId::Hianime, &stood.state)
        .expect("hianime")
        .resolve(&CLOSED, &uncounted, &ask("13", None))
        .await
        .expect("served from memory");
    let listed = served.listed.expect("listed");
    assert_eq!(listed.episode, "13");
    assert!(listed.unverified, "past the count the listing was read to");
}

#[tokio::test]
async fn rows_kept_under_a_label_the_listing_no_longer_gives_their_row_are_not_played() {
    // Read past a count no reading reached, row 13 of each copy is
    // episode 13, and its rows are kept under 13. Read again, row 13
    // is a recap, 12.5: what was kept under 13 is the recap's, and no
    // longer episode 13's, and the copy has no row it lists now.
    let thirteen = page_on(1, "stream/mal/9/13/sub");
    let copy_13 = page_on(0, "stream/s-2/5013/sub");
    let stood = stood(
        Addresses::default()
            .says(&thirteen, Says::Plays)
            .says(&copy_13, Says::Plays),
    );
    let (mut standard, mut uncensored) = (twelve(100), twelve(200));
    standard.push(row(113, 13, None));
    uncensored.push(row(213, 13, None));
    taught_copies(
        &stood.state,
        &standard,
        &uncensored,
        vec![
            (113, vec![server(&thirteen)]),
            (213, vec![server(&copy_13)]),
        ],
        true,
    )
    .await;
    standard[12] = row(113, 13, Some("12.5"));
    uncensored[12] = row(213, 13, Some("12.5"));
    taught_copies(&stood.state, &standard, &uncensored, Vec::new(), false).await;
    for version in [None, Some("uncensored")] {
        let failed = played(&stood, &CLOSED, "13", version).await;
        assert!(
            matches!(failed, Err(SourceError::Inconclusive)),
            "{version:?}: {failed:?}"
        );
    }
    assert!(stood.sites.asked().is_empty(), "{:?}", stood.sites.asked());
    assert!(
        kept(&stood).versions.is_empty(),
        "no copy but the numbered one has a row it lists now"
    );
}

#[tokio::test]
async fn an_episode_past_the_count_is_unverified_only_in_a_copy_left_unread_there() {
    // The standard copy's rows past the count were read; the uncensored
    // copy's were left as they came.
    let thirteen = page_on(1, "stream/mal/9/13/sub");
    let copy_13 = page_on(0, "stream/s-2/5013/sub");
    let stood = stood(
        Addresses::default()
            .says(&thirteen, Says::Plays)
            .says(&copy_13, Says::Plays),
    );
    let (mut standard, mut uncensored) = (twelve(100), twelve(200));
    standard.push(row(113, 13, None));
    uncensored.push(row(213, 13, None));
    taught_apart(
        &stood.state,
        (&standard, false),
        (&uncensored, true),
        vec![
            (113, vec![server(&thirteen)]),
            (213, vec![server(&copy_13)]),
        ],
    )
    .await;
    for (version, unverified) in [(None, false), (Some("uncensored"), true)] {
        let served = played(&stood, &CLOSED, "13", version)
            .await
            .expect("served from memory");
        let listed = served.listed.expect("listed");
        assert_eq!(listed.unverified, unverified, "{version:?}");
    }
}

#[tokio::test]
async fn rows_kept_for_an_episode_the_listing_now_gives_another_row_are_not_played() {
    // Read past a count no reading reached, row 13 is episode 13. Read
    // again, row 13 is a recap and episode 13 is row 14: what was kept
    // under 13 was read for row 13, the recap's, and is not episode
    // 13's.
    let thirteen = page_on(1, "stream/mal/9/13/sub");
    let stood = stood(Addresses::default().says(&thirteen, Says::Plays));
    let mut standard = twelve(100);
    standard.push(row(113, 13, None));
    taught_with(
        &stood.state,
        &standard,
        vec![(113, vec![server(&thirteen)])],
        true,
    )
    .await;
    standard[12] = row(113, 13, Some("12.5"));
    standard.push(row(114, 14, Some("13")));
    taught_with(&stood.state, &standard, Vec::new(), false).await;
    let failed = played(&stood, &CLOSED, "13", None).await;
    assert!(
        matches!(failed, Err(SourceError::Inconclusive)),
        "{failed:?}"
    );
    assert!(stood.sites.asked().is_empty(), "{:?}", stood.sites.asked());
}

#[tokio::test]
async fn an_extra_whose_own_rows_were_read_at_another_row_goes_when_its_guesses_are_gone() {
    // The recap's own rows were read when it was row 13; a later read
    // lists it at row 14. Those rows are not its rows now: they are not
    // played, and with its guess gone it has no rows of its own that
    // play, so it leaves the listing.
    let fourteen = page_on(1, "stream/mal/9/14/sub");
    let stood = stood(Addresses::default().says(&fourteen, Says::Gone));
    let mut standard = twelve(100);
    standard.push(row(113, 13, Some("12.5")));
    taught_with(
        &stood.state,
        &standard,
        vec![
            (101, vec![server(&numbered_1())]),
            (113, vec![server(&numbered_13())]),
        ],
        false,
    )
    .await;
    standard[12] = row(113, 13, Some("13"));
    standard.push(row(114, 14, Some("12.5")));
    taught_with(&stood.state, &standard, Vec::new(), false).await;
    let failed = played(&stood, &CLOSED, "12.5", None).await;
    assert!(
        matches!(failed, Err(SourceError::Inconclusive)),
        "{failed:?}"
    );
    assert_eq!(stood.sites.asked(), [fourteen]);
    let kept = memory::listing(&stood.state.cache_pool, KITSU).expect("kept");
    assert!(kept.copy(None).expect("numbered").extras.is_empty());
}

#[tokio::test]
async fn an_episode_within_the_count_plays_as_the_episode_it_is() {
    let stood = stood(Addresses::default().says(&numbered_1(), Says::Plays));
    let mut standard = twelve(100);
    standard.push(row(113, 13, None));
    taught_with(
        &stood.state,
        &standard,
        vec![(101, vec![server(&numbered_1())])],
        true,
    )
    .await;
    let served = played(&stood, &CLOSED, "1", None)
        .await
        .expect("served from memory");
    assert!(!served.listed.expect("listed").unverified);
}

#[tokio::test]
async fn a_recap_an_earlier_version_numbered_otherwise_says_its_former_number() {
    let stood = stood(Addresses::default().says(&numbered_13(), Says::Plays));
    let mut standard = twelve(100);
    let mut recap = row(113, 13, Some("12.5"));
    recap.former_tag = Some("24.5".to_string());
    standard.push(recap);
    taught(&stood.state, &standard).await;
    let served = played(&stood, &CLOSED, "12.5", None)
        .await
        .expect("served from memory");
    assert_eq!(
        served.listed.expect("listed").former.as_deref(),
        Some("24.5")
    );
}

#[tokio::test]
async fn a_recap_asked_by_the_number_an_earlier_version_gave_it_plays_as_it_is_listed_now() {
    // A history row from an earlier version asks for the recap as
    // 24.5, the number that version gave it; the listing calls it 12.5
    // now. The released play finds a row by the tag it had when no row
    // has the tag now, and so does the memory: from the recap's own
    // rows, and guessed by its row.
    let mut standard = twelve(100);
    let mut recap = row(113, 13, Some("12.5"));
    recap.former_tag = Some("24.5".to_string());
    standard.push(recap);
    for rows in [
        vec![(113, vec![server(&numbered_13())])],
        vec![(101, vec![server(&numbered_1())])],
    ] {
        let stood = stood(Addresses::default().says(&numbered_13(), Says::Plays));
        taught_with(&stood.state, &standard, rows, false).await;
        let served = played(&stood, &CLOSED, "24.5", None)
            .await
            .expect("served from memory");
        assert_eq!(served.stream.url, master_of(&numbered_13()));
        let listed = served.listed.expect("listed");
        assert_eq!(listed.episode, "12.5");
        assert_eq!(listed.former.as_deref(), Some("24.5"));
        assert!(stood.hianime.asked().is_empty());
    }
}

#[tokio::test]
async fn an_episode_asked_in_another_spelling_of_its_number_plays_as_it_is_listed() {
    // The released play matches a tag by its number: 1.0 is episode 1,
    // 12.50 is the recap 12.5, and so is its former 24.50.
    let mut standard = twelve(100);
    let mut recap = row(113, 13, Some("12.5"));
    recap.former_tag = Some("24.5".to_string());
    standard.push(recap);
    let stood = stood(
        Addresses::default()
            .says(&numbered_13(), Says::Plays)
            .says(&copy_1(), Says::Plays),
    );
    taught(&stood.state, &standard).await;
    for (asked, version, listed) in [
        ("1.0", Some("uncensored"), "1"),
        ("12.50", None, "12.5"),
        ("24.50", None, "12.5"),
    ] {
        let served = played(&stood, &CLOSED, asked, version)
            .await
            .expect("served from memory");
        assert_eq!(served.listed.expect("listed").episode, listed, "{asked}");
    }
}

#[tokio::test]
async fn an_extra_with_rows_in_another_audio_stays_when_its_guesses_are_gone() {
    let stood = stood(Addresses::default().says(&numbered_13(), Says::Gone));
    let mut standard = twelve(100);
    standard.push(row(113, 13, Some("12.5")));
    taught_with(
        &stood.state,
        &standard,
        vec![
            (101, vec![server(&numbered_1())]),
            (
                113,
                vec![server_in(&page_on(1, "stream/mal/9/13/dub"), "dub")],
            ),
        ],
        false,
    )
    .await;
    let failed = played(&stood, &CLOSED, "12.5", None).await;
    assert!(
        matches!(failed, Err(SourceError::Inconclusive)),
        "{failed:?}"
    );
    let dub = registry::source(SourceId::Hianime, &stood.state)
        .expect("hianime")
        .kept_playable(&show(), Audio::Dub);
    assert_eq!(dub.extras, ["12.5"]);
}

#[tokio::test]
async fn a_stream_served_from_memory_is_measured_by_the_site_that_served_it() {
    let stood = stood(Addresses::default().says(&copy_1(), Says::Plays));
    taught_with_an_appended_recap(&stood.state).await;
    let source = registry::source(SourceId::Hianime, &stood.state).expect("hianime");
    let served = source
        .resolve(&CLOSED, &show(), &ask("1", Some("uncensored")))
        .await
        .expect("served from memory");
    assert_eq!(source.measure(&CLOSED, &served).await, Some(LENGTH));
    assert_eq!(
        stood.sites.asked(),
        [copy_1(), format!("length of {}", master_of(&copy_1()))]
    );
    assert!(stood.hianime.asked().is_empty());
}

#[tokio::test]
async fn an_extra_whose_guesses_in_one_audio_are_gone_is_offered_only_in_the_other() {
    let stood = stood(Addresses::default().says(&numbered_13(), Says::Gone));
    let mut standard = twelve(100);
    standard.push(row(113, 13, Some("12.5")));
    taught_with(
        &stood.state,
        &standard,
        vec![
            (101, vec![server(&numbered_1())]),
            (
                113,
                vec![server_in(&page_on(1, "stream/mal/9/13/dub"), "dub")],
            ),
        ],
        false,
    )
    .await;
    assert_eq!(kept(&stood).extras, ["12.5"]);
    let failed = played(&stood, &CLOSED, "12.5", None).await;
    assert!(
        matches!(failed, Err(SourceError::Inconclusive)),
        "{failed:?}"
    );
    assert!(kept(&stood).extras.is_empty(), "gone in sub");
    let dub = registry::source(SourceId::Hianime, &stood.state)
        .expect("hianime")
        .kept_playable(&show(), Audio::Dub);
    assert_eq!(dub.extras, ["12.5"]);
    // Known gone, its guesses are not asked again.
    let asked = stood.sites.asked().len();
    let _ = played(&stood, &CLOSED, "12.5", None).await;
    assert_eq!(stood.sites.asked().len(), asked);
}

#[tokio::test]
async fn an_extra_still_guessable_in_another_audio_stays_when_its_guesses_in_one_are_gone() {
    // No rows of its own, but the first episode names its numbered
    // address in both audios: every sub guess answering gone says
    // nothing of the dub address, so the extra stays for dub.
    let stood = stood(Addresses::default().says(&numbered_13(), Says::Gone));
    let mut standard = twelve(100);
    standard.push(row(113, 13, Some("12.5")));
    taught_with(
        &stood.state,
        &standard,
        vec![(
            101,
            vec![
                server(&numbered_1()),
                server_in(&page_on(1, "stream/mal/9/1/dub"), "dub"),
            ],
        )],
        false,
    )
    .await;
    let failed = played(&stood, &CLOSED, "12.5", None).await;
    assert!(
        matches!(failed, Err(SourceError::Inconclusive)),
        "{failed:?}"
    );
    assert!(kept(&stood).extras.is_empty(), "gone in sub");
    let dub = registry::source(SourceId::Hianime, &stood.state)
        .expect("hianime")
        .kept_playable(&show(), Audio::Dub);
    assert_eq!(dub.extras, ["12.5"]);
    // Known gone in sub, its sub guesses are not asked again.
    let asked = stood.sites.asked().len();
    let _ = played(&stood, &CLOSED, "12.5", None).await;
    assert_eq!(stood.sites.asked().len(), asked);
}

#[tokio::test]
async fn an_extra_whose_only_own_rows_are_elsewhere_goes_when_its_guesses_are_gone() {
    let stood = stood(Addresses::default().says(&numbered_13(), Says::Gone));
    let mut standard = twelve(100);
    standard.push(row(113, 13, Some("12.5")));
    taught_with(
        &stood.state,
        &standard,
        vec![
            (101, vec![server(&numbered_1())]),
            (113, vec![server_in(ELSEWHERE, "dub")]),
        ],
        false,
    )
    .await;
    let _ = played(&stood, &CLOSED, "12.5", None).await;
    let kept = memory::listing(&stood.state.cache_pool, KITSU).expect("kept");
    assert!(kept.copy(None).expect("numbered").extras.is_empty());
}

#[tokio::test]
async fn nothing_is_offered_from_memory_where_no_site_can_be_built() {
    let hianime = Arc::new(TableProvider::new().answering_as(ProviderId::Hianime));
    let state = state_providing(
        NOWHERE,
        decided(true),
        ProviderSet::listing(vec![ProviderId::Hianime]).with_stub(hianime),
    );
    taught_with_an_appended_recap(&state).await;
    let kept = registry::source(SourceId::Hianime, &state)
        .expect("hianime")
        .kept_playable(&show(), Audio::Sub);
    assert_eq!(kept, crate::sources::KeptPlayable::default());
}

#[tokio::test(start_paused = true)]
async fn what_is_remembered_takes_no_more_than_its_share_of_an_open_asks_budget() {
    // Asked first for an extra with its site open, the memory's address
    // never answers. The site is still asked, and the whole ask ends
    // within its budget, so no cut past it is laid at the site's door.
    let stood = stood(Addresses::default().says(&numbered_13(), Says::Hangs));
    taught_with_an_appended_recap(&stood.state).await;
    let budget = Budget {
        first_answer: None,
        total: std::time::Duration::from_secs(21),
    };
    let ask = EpisodeAsk {
        budget,
        ..ask("12.5", None)
    };
    let source = registry::source(SourceId::Hianime, &stood.state).expect("hianime");
    let answered = tokio::time::timeout(budget.total, source.resolve(&OPEN, &show(), &ask)).await;
    assert!(answered.is_ok(), "ended within its budget");
    assert_eq!(stood.sites.asked(), [numbered_13()]);
    assert!(!stood.hianime.asked().is_empty(), "the site was asked");
}

#[tokio::test(start_paused = true)]
async fn a_site_out_of_the_time_the_memory_left_it_is_not_counted_failed() {
    // The memory took its share, and hianime's site, asked within the
    // rest, would have answered within its whole budget but not within
    // what was left: that says nothing of the site.
    let stood = stood_with(
        Addresses::default().says(&numbered_13(), Says::Hangs),
        None,
        TableProvider::new().delaying(std::time::Duration::from_secs(15)),
    );
    taught_with_an_appended_recap(&stood.state).await;
    let ask = EpisodeAsk {
        budget: Budget {
            first_answer: None,
            total: std::time::Duration::from_secs(21),
        },
        ..ask("12.5", None)
    };
    let source = registry::source(SourceId::Hianime, &stood.state).expect("hianime");
    let failed = source.resolve(&OPEN, &show(), &ask).await;
    assert!(failed.is_err(), "{failed:?}");
    assert!(!stood.hianime.asked().is_empty(), "the site was asked");
    let kept = crate::sources::health::kept(&stood.state.cache_pool, SourceId::Hianime);
    assert!(
        matches!(kept, crate::sources::health::Health::Up { misses: 0, .. }),
        "{kept:?}"
    );
}

#[tokio::test(start_paused = true)]
async fn a_site_out_of_its_budget_after_a_memory_that_took_next_to_nothing_is_counted_slow() {
    // The memory gave up in a moment: the site had next to its whole
    // budget, and running out of it is the site's failure.
    let stood = stood_with(
        Addresses::default().says(
            &numbered_13(),
            Says::FailsAfter(std::time::Duration::from_millis(100)),
        ),
        None,
        TableProvider::new().delaying(std::time::Duration::from_secs(25)),
    );
    taught_with_an_appended_recap(&stood.state).await;
    let ask = EpisodeAsk {
        budget: Budget {
            first_answer: None,
            total: std::time::Duration::from_secs(21),
        },
        ..ask("12.5", None)
    };
    let source = registry::source(SourceId::Hianime, &stood.state).expect("hianime");
    let failed = source.resolve(&OPEN, &show(), &ask).await;
    assert!(failed.is_err(), "{failed:?}");
    let kept = crate::sources::health::kept(&stood.state.cache_pool, SourceId::Hianime);
    assert!(
        matches!(
            kept,
            crate::sources::health::Health::Up {
                misses: 0,
                slow: 1,
                ..
            }
        ),
        "{kept:?}"
    );
}

/// A play from memory of the appended recap, guessed at its row 13
/// with the rows of episode 1 `rows` remembered, while a newer read
/// lists another extra before it, at row 13, so the recap sits at row
/// 14. What is kept once the guess answered gone.
async fn guessed_while_the_recap_moved(rows: Vec<ServerEmbed>) -> memory::Listing {
    let stood = stood(Addresses::default().says(&numbered_13(), Says::Gone));
    let mut standard = twelve(100);
    standard.push(row(113, 13, Some("12.5")));
    taught_with(&stood.state, &standard, vec![(101, rows)], false).await;
    let on = on_in(&stood.state).await;
    let state = Arc::downgrade(&stood.state);
    *stood.sites.learning.lock().expect("hook") = Some(Box::new(move || {
        let state = state.upgrade().expect("the state");
        let mut standard = twelve(100);
        standard.push(row(113, 13, Some("12.4")));
        standard.push(row(114, 14, Some("12.5")));
        let uncensored = twelve(200);
        memory::learn(
            &state.cache_pool,
            on,
            KITSU,
            &Picked {
                provider: ProviderId::Hianime,
                copies: vec![
                    CopyRead {
                        kind: Some(VersionKind::Standard),
                        key: STANDARD.to_string(),
                        title: "A Show",
                        episodes: &standard,
                        unread_past: None,
                    },
                    CopyRead {
                        kind: Some(VersionKind::Uncensored),
                        key: UNCENSORED.to_string(),
                        title: "A Show (Uncensored)",
                        episodes: &uncensored,
                        unread_past: None,
                    },
                ],
                unread_past: None,
                rows: Vec::new(),
            },
            None,
        );
    }));
    let failed = played(&stood, &CLOSED, "12.5", None).await;
    assert!(failed.is_err(), "{failed:?}");
    assert_eq!(stood.sites.asked(), [numbered_13()]);
    memory::listing(&stood.state.cache_pool, KITSU).expect("kept")
}

/// Whether `kept` lists the recap at row 14, and guesses it in every
/// audio.
fn recap_at_14_guessed(kept: &memory::Listing) -> bool {
    let standard = kept.copy(None).expect("the standard copy");
    let listed = standard
        .extras
        .iter()
        .any(|extra| extra.label == "12.5" && extra.slot == 14);
    listed && kept.gone.is_empty()
}

#[tokio::test]
async fn an_extra_a_newer_listing_moved_is_not_forgotten_for_a_gone_guess_at_its_old_row() {
    // The recap's guess at row 13 answered gone, and nothing else could
    // play it: it would leave the listing. But a newer read moved it to
    // row 14, which the gone guess says nothing of, and it stays.
    let kept = guessed_while_the_recap_moved(vec![server(&numbered_1())]).await;
    assert!(recap_at_14_guessed(&kept), "{kept:?}");
}

#[tokio::test]
async fn an_extra_a_newer_listing_moved_is_still_guessed_in_the_audio_of_a_gone_guess() {
    // As above, with a guess left in the dub: the recap would be no
    // longer guessed in the sub. At row 14 it has not been guessed
    // there, and still is.
    let dub = page_on(1, "stream/mal/9/1/dub");
    let kept =
        guessed_while_the_recap_moved(vec![server(&numbered_1()), server_in(&dub, "dub")]).await;
    assert!(recap_at_14_guessed(&kept), "{kept:?}");
}

/// The standard copy's first episode, at an address of the first site
/// asked by number: a second row for it.
fn other_1() -> String {
    page_on(0, "stream/s-1/1001/sub")
}

#[tokio::test(start_paused = true)]
async fn a_remembered_row_that_never_answers_leaves_time_for_the_next() {
    // hianime is closed, and the first remembered row of the episode
    // never answers: the next is still asked, and plays, within the
    // ask's budget.
    let stood = stood(
        Addresses::default()
            .says(&numbered_1(), Says::Hangs)
            .says(&other_1(), Says::Plays),
    );
    taught_with(
        &stood.state,
        &twelve(100),
        vec![(101, vec![server(&numbered_1()), server(&other_1())])],
        false,
    )
    .await;
    let ask = EpisodeAsk {
        budget: Budget {
            first_answer: None,
            total: std::time::Duration::from_secs(20),
        },
        ..ask("1", None)
    };
    let source = registry::source(SourceId::Hianime, &stood.state).expect("hianime");
    let served = tokio::time::timeout(ask.budget.total, source.resolve(&CLOSED, &show(), &ask))
        .await
        .expect("within the budget")
        .expect("served from memory");
    assert_eq!(served.stream.url, master_of(&other_1()));
    assert_eq!(stood.sites.asked(), [numbered_1(), other_1()]);
}

#[tokio::test(start_paused = true)]
async fn a_remembered_row_that_never_answers_leaves_the_next_its_share_of_the_memorys_time() {
    // hianime is open, and the appended recap is asked of the memory
    // first, for a third of the budget: its first row never answers,
    // and the next still plays within that third, before hianime is
    // asked.
    let stood = stood(
        Addresses::default()
            .says(&numbered_13(), Says::Hangs)
            .says(&other_1(), Says::Plays),
    );
    let mut standard = twelve(100);
    standard.push(row(113, 13, Some("12.5")));
    taught_with(
        &stood.state,
        &standard,
        vec![(113, vec![server(&numbered_13()), server(&other_1())])],
        false,
    )
    .await;
    let ask = EpisodeAsk {
        budget: Budget {
            first_answer: None,
            total: std::time::Duration::from_secs(21),
        },
        ..ask("12.5", None)
    };
    let source = registry::source(SourceId::Hianime, &stood.state).expect("hianime");
    let served = source
        .resolve(&OPEN, &show(), &ask)
        .await
        .expect("served from memory");
    assert_eq!(served.stream.url, master_of(&other_1()));
    assert_eq!(stood.sites.asked(), [numbered_13(), other_1()]);
    assert!(stood.hianime.asked().is_empty(), "hianime was not asked");
}

#[tokio::test(start_paused = true)]
async fn an_extras_own_row_that_never_answers_leaves_time_for_its_guess() {
    // The appended recap's own remembered row never answers, and its
    // guess by its row plays after a second: the guess is still asked,
    // and plays, within the ask's budget.
    let own_13 = page_on(0, "stream/s-1/1013/sub");
    let stood = stood(Addresses::default().says(&own_13, Says::Hangs).says(
        &numbered_13(),
        Says::PlaysAfter(std::time::Duration::from_secs(1)),
    ));
    let mut standard = twelve(100);
    standard.push(row(113, 13, Some("12.5")));
    taught_with(
        &stood.state,
        &standard,
        vec![
            (101, vec![server(&numbered_1())]),
            (113, vec![server(&own_13)]),
        ],
        false,
    )
    .await;
    let ask = EpisodeAsk {
        budget: Budget {
            first_answer: None,
            total: std::time::Duration::from_secs(20),
        },
        ..ask("12.5", None)
    };
    let source = registry::source(SourceId::Hianime, &stood.state).expect("hianime");
    let served = tokio::time::timeout(ask.budget.total, source.resolve(&CLOSED, &show(), &ask))
        .await
        .expect("within the budget")
        .expect("served from memory");
    assert_eq!(served.stream.url, master_of(&numbered_13()));
    assert_eq!(stood.sites.asked(), [own_13, numbered_13()]);
}

#[tokio::test(start_paused = true)]
async fn an_extras_own_row_keeps_the_time_a_guess_no_site_reads_would_have_had() {
    // The appended recap's own row plays after fifteen seconds. Its
    // only guess by its row is on a host no site here reads, so it is
    // never asked: the own row is the last address, and has the whole
    // budget, not a window that holds time back for that guess.
    let own_13 = page_on(0, "stream/s-1/1013/sub");
    let stood = stood(Addresses::default().says(
        &own_13,
        Says::PlaysAfter(std::time::Duration::from_secs(15)),
    ));
    let mut standard = twelve(100);
    standard.push(row(113, 13, Some("12.5")));
    taught_with(
        &stood.state,
        &standard,
        vec![
            (
                101,
                vec![server("https://elsewhere.invalid/stream/mal/9/1/sub")],
            ),
            (113, vec![server(&own_13)]),
        ],
        false,
    )
    .await;
    let ask = EpisodeAsk {
        budget: Budget {
            first_answer: None,
            total: std::time::Duration::from_secs(20),
        },
        ..ask("12.5", None)
    };
    let source = registry::source(SourceId::Hianime, &stood.state).expect("hianime");
    let served = tokio::time::timeout(ask.budget.total, source.resolve(&CLOSED, &show(), &ask))
        .await
        .expect("within the budget")
        .expect("served from memory");
    assert_eq!(served.stream.url, master_of(&own_13));
    assert_eq!(stood.sites.asked(), [own_13]);
}

/// A stream played from memory names the server hianime's row named
/// it under, as a play of hianime's listing would; one played at an
/// address guessed by its row names none, since no row named it.
#[tokio::test]
async fn a_stream_played_from_memory_names_its_rows_server() {
    let stood = stood(
        Addresses::default()
            .says(&copy_1(), Says::Plays)
            .says(&numbered_13(), Says::Plays),
    );
    taught_with_an_appended_recap(&stood.state).await;
    let served = played(&stood, &CLOSED, "1", Some("uncensored"))
        .await
        .expect("its own row");
    assert_eq!(served.stream.read_from.server.as_deref(), Some("HD-1"));
    let guessed = played(&stood, &CLOSED, "12.5", None)
        .await
        .expect("guessed by its row");
    assert_eq!(guessed.stream.read_from.server, None);
}

#[cfg(test)]
#[path = "memory_play_captioned_test.rs"]
mod captioned_tests;
