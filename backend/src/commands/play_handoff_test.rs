//! The two handoffs — external player and Syncplay — resolve the
//! same way the embedded player does.

use super::play::PlayArgs;
use crate::app::AppState;
use crate::scraper::table_provider::TableProvider;

fn state_for(td: &tempfile::TempDir, provider: &std::sync::Arc<TableProvider>) -> AppState {
    use crate::meta::kitsu::KitsuClient;
    use crate::proxy::{AppSecret, ProxyOrigin, SessionTable};
    AppState {
        secret: AppSecret::random(),
        sessions: SessionTable::new(),
        proxy_http: crate::offline::client(),
        host_budget: crate::proxy::host_budget::HostBudget::fresh(),
        meta_http: crate::offline::client(),
        proxy_origin: ProxyOrigin::new("127.0.0.1", 12_345),
        bundled_bin: None,
        legacy_sweep: crate::legacy_script::SweepReport::default(),
        history_path: td.path().join("history"),
        providers: crate::provider_set::ProviderSet::for_tests()
            .with_stub(std::sync::Arc::clone(provider)),
        image_cache_dir: td.path().join("images"),
        cache_pool: crate::cache::open_in_memory().expect("in-mem cache pool"),
        kitsu: KitsuClient::with_base(crate::offline::client(), "http://127.0.0.1:1"),
        config_path: td.path().join("config.toml"),
        state_dir: td.path().join("state"),
        internal_secret: crate::account::InternalSecret::random(),
        mal_refresh: crate::meta::mal_user::MalRefreshState::new(),
        account_write_locks: crate::commands::account::AccountWriteLocks::new(),
        availability_refreshes: crate::commands::availability_refresh::AvailabilityRefreshes::new(),
        ids_reads: crate::commands::IdsReads::new(),
        detail_reads: crate::commands::DetailReads::new(),
        fill_lookups: crate::commands::FillLookups::new(),
        flags: crate::flags::FlagStore::fixed(crate::flags::DECLARED),
    }
}

/// One show every search finds, one episode streaming in sub from a
/// master that validates.
fn stub_provider() -> std::sync::Arc<TableProvider> {
    std::sync::Arc::new(TableProvider::one_show(
        "",
        ("handoff-show-7", "Handoff Show"),
        &[(71, 1)],
        &[71],
        "https://cdn.example/m/master.m3u8",
    ))
}

/// A handoff asked for now, from no Kitsu page.
fn asked_now(state: &AppState) -> crate::history::guard::Asked<'static> {
    crate::history::guard::Asked::now(&state.history_path, None)
}

fn args_for() -> PlayArgs {
    serde_json::from_value(serde_json::json!({
        "title": "Handoff Show",
        "episode": "1",
        "mode": "sub",
    }))
    .expect("args")
}

#[tokio::test]
async fn the_handoff_resolves_through_the_native_walk() {
    // Both handoffs used to shell out to the script for the stream URL.
    // The provider is anidb now, and the walk that serves the embedded
    // player serves these too — which is what this asserts: the state's
    // provider base is the stub below, and the launch args come back
    // carrying the URL that stub answered with.
    let server = stub_provider();
    let td = tempfile::tempdir().expect("td");
    let state = state_for(&td, &server);
    let (launch, _watch) =
        super::play_handoff::resolve_launch_args(&state, &args_for(), asked_now(&state))
            .await
            .expect("the native walk resolves the stream");
    assert!(
        launch.stream_url.ends_with("/m/master.m3u8"),
        "the handoff plays what the walk resolved: {}",
        launch.stream_url
    );
    assert_eq!(
        launch.referer, None,
        "anidb streams carry no referer requirement, as the embedded path already records"
    );
    assert_eq!(
        launch.title.as_deref(),
        Some("Handoff Show · ep 1"),
        "the player window keeps naming the Kitsu title and episode"
    );
}

/// A handoff's resolve is a positive availability fact like the
/// embedded player's: the provider that served the stream is
/// remembered, so the next operation for the show starts from it.
#[tokio::test]
async fn a_handoff_resolve_remembers_the_provider_that_served_it() {
    let server = stub_provider();
    let td = tempfile::tempdir().expect("td");
    let state = state_for(&td, &server);
    let mut args = args_for();
    args.kitsu_id = Some("hs-7".into());
    super::play_handoff::resolve_launch_args(&state, &args, asked_now(&state))
        .await
        .expect("the native walk resolves the stream");
    assert_eq!(
        crate::commands::availability::cached_provider(&state, "hs-7", "sub"),
        Some(crate::scraper::provider::ProviderId::TestA),
        "the provider that served the handoff is remembered"
    );
}

#[tokio::test]
async fn a_handoff_miss_surfaces_the_walks_verdict() {
    // A clean no-results walk is the show being absent, not a
    // spawn failure — the caller renders it as such.
    let server = std::sync::Arc::new(TableProvider::new());
    let td = tempfile::tempdir().expect("td");
    let state = state_for(&td, &server);
    let mut args = args_for();
    args.kitsu_id = Some("hs-8".into());
    let err = super::play_handoff::resolve_launch_args(&state, &args, asked_now(&state))
        .await
        .expect_err("nothing matches");
    assert!(matches!(err, crate::error::AniError::NoResults));
    // The one verdict that proves absence is persisted here as on
    // the play path, named as the provider's whose miss it is.
    let row = crate::cache::meta_cache_get(
        &state.cache_pool,
        &crate::commands::availability::cache_key("hs-8", "sub"),
    )
    .expect("cache read")
    .expect("a clean miss is persisted");
    let row: crate::commands::availability::AvailabilityResponse =
        serde_json::from_str(&row).expect("row parses");
    assert!(!row.available);
    assert_eq!(
        row.provider,
        Some(crate::scraper::provider::ProviderId::TestA),
        "named as the provider's whose miss it is"
    );
}

/// The handoff describes the launch from the resolve, referer
/// included — the external player and Syncplay both take one, and a
/// stream whose CDN checks it plays nowhere without it.
/// The players fetch their subtitles themselves, so the handoff hands
/// them the tracks' upstream URLs — the referer flag they already get
/// covers those fetches too.
#[test]
fn launch_args_carry_the_resolves_sidecar_tracks() {
    let cfg = crate::config::Config::default();
    let native = crate::commands::play_native_resolve::NativeResolved {
        slug: "the-show-77".into(),
        title: "The Show".into(),
        master_url: "https://cdn.example/x/master.m3u8".into(),
        episode_cap: Some(3),
        numbering_offset: 0,
        extra_tags: Vec::new(),
        resolved_slot: 1,
        resolved_tag: None,
        provider: crate::scraper::provider::ProviderId::TestA,
        referer: Some("https://embed.example/".into()),
        subtitles: vec![crate::scraper::provider::SubtitleTrack {
            lang: "en".into(),
            label: "English".into(),
            default: true,
            url: "https://cdn.example/x/subs/en.vtt".into(),
        }],
        versions: Vec::new(),
        version: None,
        former_tags: Vec::new(),
        other_copies: Vec::new(),
        listing: Vec::new(),
        unread_past: None,
        heard: None,
        read_from: Default::default(),
        separate_audio: false,
    };
    let launch = super::play_handoff::launch_args_for(native, &args_for(), &cfg);
    assert_eq!(
        launch.subtitle_urls,
        vec!["https://cdn.example/x/subs/en.vtt".to_string()]
    );
}

#[test]
fn launch_args_carry_the_resolves_referer() {
    let cfg = crate::config::Config::default();
    let native = |referer: Option<&str>| crate::commands::play_native_resolve::NativeResolved {
        slug: "the-show-77".into(),
        title: "The Show".into(),
        master_url: "https://cdn.example/x/master.m3u8".into(),
        episode_cap: Some(3),
        numbering_offset: 0,
        extra_tags: Vec::new(),
        resolved_slot: 1,
        resolved_tag: None,
        provider: crate::scraper::provider::ProviderId::TestA,
        referer: referer.map(str::to_string),
        subtitles: Vec::new(),
        versions: Vec::new(),
        version: None,
        former_tags: Vec::new(),
        other_copies: Vec::new(),
        listing: Vec::new(),
        unread_past: None,
        heard: None,
        read_from: Default::default(),
        separate_audio: false,
    };
    let with = super::play_handoff::launch_args_for(
        native(Some("https://embed.example/")),
        &args_for(),
        &cfg,
    );
    assert_eq!(with.stream_url, "https://cdn.example/x/master.m3u8");
    assert_eq!(with.referer.as_deref(), Some("https://embed.example/"));
    let without = super::play_handoff::launch_args_for(native(None), &args_for(), &cfg);
    assert_eq!(without.referer, None);
}

/// A player that takes one subtitle file takes the first listed, so
/// the list leads with the track the built-in player starts on: the
/// show's remembered language, else the user's, else the provider's
/// default; the provider's order stands otherwise.
#[test]
fn launch_args_lead_with_the_track_the_built_in_player_starts_on() {
    use crate::scraper::provider::SubtitleTrack;
    let track = |lang: &str, default: bool| SubtitleTrack {
        lang: lang.into(),
        label: lang.into(),
        default,
        url: format!("https://cdn.example/x/subs/{lang}.vtt"),
    };
    let cfg = crate::config::Config::default();
    let native = crate::commands::play_native_resolve::NativeResolved {
        slug: "show-1".into(),
        provider: crate::scraper::provider::ProviderId::TestA,
        title: "Show".into(),
        master_url: "https://cdn.example/x/master.m3u8".into(),
        episode_cap: None,
        numbering_offset: 0,
        extra_tags: vec![],
        resolved_slot: 1,
        resolved_tag: None,
        referer: None,
        subtitles: vec![track("ar", false), track("en", true), track("es", false)],
        versions: Vec::new(),
        version: None,
        former_tags: Vec::new(),
        other_copies: Vec::new(),
        listing: Vec::new(),
        unread_past: None,
        heard: None,
        read_from: Default::default(),
        separate_audio: false,
    };
    let launch = super::play_handoff::launch_args_for(native.clone(), &args_for(), &cfg);
    assert_eq!(
        launch.subtitle_urls,
        vec![
            "https://cdn.example/x/subs/en.vtt".to_string(),
            "https://cdn.example/x/subs/ar.vtt".to_string(),
            "https://cdn.example/x/subs/es.vtt".to_string(),
        ]
    );
    // The user's language leads the default, as the built-in player
    // starts: a player that takes one track, or a command line that
    // cannot carry them all, reaches it first.
    let cfg = crate::config::Config {
        locale: "es-419".into(),
        ..crate::config::Config::default()
    };
    let launch = super::play_handoff::launch_args_for(native.clone(), &args_for(), &cfg);
    assert_eq!(
        launch.subtitle_urls,
        vec![
            "https://cdn.example/x/subs/es.vtt".to_string(),
            "https://cdn.example/x/subs/en.vtt".to_string(),
            "https://cdn.example/x/subs/ar.vtt".to_string(),
        ]
    );
    assert!(!launch.subtitles_off);
    // The language last picked on the show leads the locale's.
    let mut remembered = args_for();
    remembered.caption = Some("ar".into());
    let launch = super::play_handoff::launch_args_for(native.clone(), &remembered, &cfg);
    assert_eq!(
        launch.subtitle_urls,
        vec![
            "https://cdn.example/x/subs/ar.vtt".to_string(),
            "https://cdn.example/x/subs/es.vtt".to_string(),
            "https://cdn.example/x/subs/en.vtt".to_string(),
        ]
    );
    // Nothing in the user's language and no default: the built-in
    // player starts with none, so the external one starts with its
    // subtitles off too.
    let mut no_start = native.clone();
    no_start.subtitles = vec![track("ar", false), track("es", false)];
    let pt = crate::config::Config {
        locale: "pt-BR".into(),
        ..crate::config::Config::default()
    };
    let launch = super::play_handoff::launch_args_for(no_start.clone(), &args_for(), &pt);
    assert!(launch.subtitles_off, "no track to start on");
    let launch = super::play_handoff::launch_args_for(no_start, &args_for(), &cfg);
    assert!(!launch.subtitles_off, "the user's language is there");
    // Off remembered: the same order, the player's subtitles off.
    let mut off = args_for();
    off.caption = Some("off".into());
    let launch = super::play_handoff::launch_args_for(native, &off, &cfg);
    assert_eq!(launch.subtitle_urls[0], "https://cdn.example/x/subs/es.vtt");
    assert!(launch.subtitles_off);
}

mod default_first_props {
    use super::super::play_handoff::subtitle_urls_preferred;
    use crate::scraper::provider::SubtitleTrack;
    use proptest::prelude::*;

    /// Languages and default flags vary freely; URLs are distinct by
    /// position, as a listing never names one file twice and the
    /// order properties below tell tracks apart by URL.
    fn tracks() -> impl Strategy<Value = Vec<SubtitleTrack>> {
        prop::collection::vec(("[a-z]{2}", any::<bool>()), 0..6).prop_map(|rows| {
            rows.into_iter()
                .enumerate()
                .map(|(i, (lang, default))| SubtitleTrack {
                    label: lang.clone(),
                    url: format!("https://cdn.example/{i}.vtt"),
                    lang,
                    default,
                })
                .collect()
        })
    }

    proptest! {
        /// Every URL survives, exactly once, and the first is the track
        /// the built-in player starts on: one in the user's language
        /// when the listing has one, else a default when it has one.
        #[test]
        fn the_urls_are_a_permutation_led_by_the_start(tracks in tracks()) {
            let urls = subtitle_urls_preferred(&tracks, crate::scraper::track_preference::Wanted::locale("en"));
            let mut expected: Vec<String> = tracks.iter().map(|t| t.url.clone()).collect();
            let mut got = urls.clone();
            expected.sort();
            got.sort();
            prop_assert_eq!(got, expected);
            if let Some(first) = urls.first() {
                let first = tracks.iter().find(|t| &t.url == first).expect("listed");
                if tracks.iter().any(|t| t.lang == "en") {
                    prop_assert_eq!(first.lang.as_str(), "en");
                } else if tracks.iter().any(|t| t.default) {
                    prop_assert!(first.default);
                }
            }
        }

        /// The URLs follow the preference order, the user's locale
        /// deciding it: the user's own language, then the default, then
        /// English, then the provider's order.
        #[test]
        fn the_urls_follow_the_preference_order(
            tracks in tracks(),
            locale in "(en|pt-BR|es-419|ru|[a-z]{2})",
        ) {
            let urls = subtitle_urls_preferred(&tracks, crate::scraper::track_preference::Wanted::locale(&locale));
            let expected: Vec<String> =
                crate::scraper::track_preference::preference_order(&tracks, crate::scraper::track_preference::Wanted::locale(&locale))
                    .into_iter()
                    .map(|i| tracks[i].url.clone())
                    .collect();
            prop_assert_eq!(urls, expected);
        }
    }
}

/// The resolve is not the watch — the spawn is. A player that fails
/// to start must leave no history row and no watched-at stamp
/// behind, so the resolve records nothing; the commands that spawn
/// record the watch once the spawn succeeded.
#[tokio::test]
async fn the_resolve_records_no_watch_before_the_spawn() {
    let server = stub_provider();
    let td = tempfile::tempdir().expect("td");
    let state = state_for(&td, &server);
    let (_launch, _native) =
        super::play_handoff::resolve_launch_args(&state, &args_for(), asked_now(&state))
            .await
            .expect("the native walk resolves the stream");
    assert!(
        !state.history_path.exists(),
        "no history row before the player has started"
    );
    assert_eq!(
        crate::commands::kitsu::watched_at_get(&state, "handoff-show-7").expect("stamp read"),
        None,
        "no watched-at stamp before the player has started"
    );
}

// ── every play gets the master ──────────────────────────────────────

const OP_MASTER: &str = "https://cdn.example/op/master.m3u8";
const OP_720: &str = "https://cdn.example/op/720/index.m3u8";

/// One show whose episode streams from a master listing a 1080 and a
/// 720 rendition, both of which answer.
fn ladder_provider() -> std::sync::Arc<TableProvider> {
    let master = std::fs::read_to_string(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .expect("repo root")
            .join("tests/fixtures/hls/master_op.m3u8"),
    )
    .expect("fixture");
    std::sync::Arc::new(
        TableProvider::one_show(
            "",
            ("handoff-show-7", "Handoff Show"),
            &[(71, 1)],
            &[71],
            OP_MASTER,
        )
        .playlist(OP_MASTER, master)
        .playlist(OP_720, "#EXTM3U\n".to_string())
        .playlist(
            "https://cdn.example/op/1080/index.m3u8",
            "#EXTM3U\n".to_string(),
        ),
    )
}

/// A request that still names a quality, as a renderer from before
/// this change sends one: the field is not read.
fn asked_at_720() -> PlayArgs {
    serde_json::from_value(serde_json::json!({
        "title": "Handoff Show",
        "episode": "1",
        "mode": "sub",
        "quality": "720",
    }))
    .expect("args")
}

fn fetched_a_rendition(provider: &TableProvider) -> bool {
    provider.count(
        |a| matches!(a, crate::scraper::table_provider::Asked::Playlist(url) if url != OP_MASTER),
    ) > 0
}

#[tokio::test]
async fn a_handoff_gets_the_master_whatever_quality_is_asked() {
    // mpv, VLC, IINA and Syncplay all adapt to the master themselves,
    // so a hand-off gets the master and fetches no rendition.
    let provider = ladder_provider();
    let td = tempfile::tempdir().expect("td");
    let state = state_for(&td, &provider);
    let (launch, _watch) =
        super::play_handoff::resolve_launch_args(&state, &asked_at_720(), asked_now(&state))
            .await
            .expect("resolves");
    assert_eq!(launch.stream_url, OP_MASTER);
    assert!(!fetched_a_rendition(&provider), "{:?}", provider.asked());
}

#[tokio::test]
async fn the_built_in_player_gets_the_master_whatever_quality_is_asked() {
    // The player starts on Auto with every level the master lists; a
    // pick in its Quality menu then chooses among them.
    let provider = ladder_provider();
    let td = tempfile::tempdir().expect("td");
    let state = state_for(&td, &provider);
    let session = super::play::play(&state, &asked_at_720())
        .await
        .expect("resolves");
    let id = crate::proxy::SessionId::parse(&session.session_id).expect("an id");
    assert_eq!(
        state
            .sessions
            .get(&id)
            .expect("the session is open")
            .upstream_url
            .as_str(),
        OP_MASTER
    );
    assert!(!fetched_a_rendition(&provider), "{:?}", provider.asked());
}
