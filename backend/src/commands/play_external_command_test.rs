use super::*;
use crate::commands::play::tests::walked_key;
use crate::commands::play::PlayArgs;
use crate::scraper::provider::{BrowseHit, EpisodeRef};
use crate::scraper::table_provider::TableProvider;
use std::sync::Arc;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

/// One show a search for `query` finds: a two-episode listing whose
/// second episode streams in sub from a master on `mock`, the CDN.
fn stub_provider(mock: &MockServer, query: &str) -> TableProvider {
    TableProvider::one_show(
        query,
        ("the-show-77", "The Show"),
        &[(701, 1), (702, 2)],
        &[702],
        &format!("{}/x/master.m3u8", mock.uri()),
    )
}

/// A listing whose provider slots and display tags diverge:
/// slot 4 is the recap tagged `3.5`, so regular episode 4 lives in
/// slot 5. Requesting display episode 4 must resolve slot 5, and the
/// history row records the episode played, 4, as the app's own
/// number, marked as such: neither the slot nor the sidecar decides
/// what it reads back as.
fn stub_provider_with_a_recap(mock: &MockServer, query: &str) -> TableProvider {
    let row = |id: u64, number: u32, tag: Option<&str>| EpisodeRef {
        id,
        number,
        number2: tag.map(str::to_string),
        former_tag: None,
        title: None,
    };
    TableProvider::new()
        .hits(
            query,
            vec![BrowseHit {
                slug: "the-show-77".into(),
                title: "The Show".into(),
                kind: None,
                jname: None,
            }],
        )
        .listing(
            77,
            vec![
                row(701, 1, None),
                row(702, 2, None),
                row(703, 3, None),
                row(704, 4, Some("3.5")),
                row(705, 5, Some("4")),
            ],
        )
        .stream(705, "sub", &format!("{}/x/master.m3u8", mock.uri()))
}

/// A player binary that records its argv and exits — the observable
/// end of the spawn-and-detach launch.
fn stage_recorder(dir: &std::path::Path) -> (std::path::PathBuf, std::path::PathBuf) {
    use std::os::unix::fs::PermissionsExt;
    let argv_file = dir.join("player-argv");
    let player = dir.join("recorder");
    std::fs::write(
        &player,
        format!(
            "#!/bin/sh\n{}\n",
            crate::stub_file::publish(&argv_file, "printf '%s\\n' \"$@\"")
        ),
    )
    .expect("write recorder");
    let mut perms = std::fs::metadata(&player).expect("meta").permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(&player, perms).expect("chmod");
    (player, argv_file)
}

fn state_for(dir: &std::path::Path, provider: &Arc<TableProvider>) -> crate::app::AppState {
    use crate::meta::kitsu::KitsuClient;
    use crate::proxy::{AppSecret, ProxyOrigin, SessionTable};
    crate::app::AppState {
        secret: AppSecret::random(),
        sessions: SessionTable::new(),
        proxy_http: reqwest::Client::new(),
        host_budget: crate::proxy::host_budget::HostBudget::fresh(),
        meta_http: reqwest::Client::new(),
        proxy_origin: ProxyOrigin::new("127.0.0.1", 12_345),
        bundled_bin: None,
        legacy_sweep: crate::legacy_script::SweepReport::default(),
        history_path: dir.join("history"),
        providers: crate::provider_set::ProviderSet::for_tests().with_stub(Arc::clone(provider)),
        image_cache_dir: dir.join("images"),
        cache_pool: crate::cache::open_in_memory().expect("in-mem pool"),
        kitsu: KitsuClient::new(reqwest::Client::new()),
        config_path: dir.join("config.toml"),
        state_dir: dir.join("state"),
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

fn play_args() -> PlayArgs {
    PlayArgs {
        locale: None,
        title: "the show".into(),
        episode: "2".into(),
        mode: "sub".into(),
        subtype: None,
        episode_count: Some(2),
        year: None,
        alt_titles: Vec::new(),
        prefetch: false,
        record_later: false,
        kitsu_id: None,
        version: None,
        guess_row: None,
        card_row: None,
        guess_id: None,
        shown_id: None,
        caption: None,
    }
}

async fn wait_for(argv_file: &std::path::Path) -> String {
    for _ in 0..100 {
        if let Ok(s) = std::fs::read_to_string(argv_file) {
            if !s.is_empty() {
                return s;
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    panic!("player was never launched (no argv recorded)");
}

#[tokio::test]
async fn a_fresh_external_play_resolves_natively_and_hands_the_player_the_master_url() {
    // Cache is empty, so the fresh path runs. Everything the walk
    // needs is stubbed on the provider origin; the provider base points at
    // a nonexistent binary, so an Ok can only come from the native
    // resolution — a subprocess attempt would fail the play.
    let mock = MockServer::start().await;
    let provider = Arc::new(stub_provider(&mock, "the show"));
    let dir = tempfile::tempdir().expect("tmp");
    let (player, argv_file) = stage_recorder(dir.path());
    let state = state_for(dir.path(), &provider);
    std::fs::write(
        &state.config_path,
        format!(
            "external_player = {}\n",
            crate::stub_file::toml_quote(&player)
        ),
    )
    .expect("write config");

    play_external(&state, &play_args()).await.expect("plays");

    let argv = wait_for(&argv_file).await;
    assert!(
        argv.contains(&format!("{}/x/master.m3u8", mock.uri())),
        "player must receive the master playlist URL; got: {argv}"
    );
    let browsed = !provider.searched().is_empty();
    assert!(browsed, "the native walk must have searched the provider");
}

#[tokio::test]
async fn an_external_play_lands_in_history_under_the_provider_slug() {
    // The subprocess used to write the history file itself; the native path
    // owns that write now, keyed on the slug like embedded play.
    let mock = MockServer::start().await;
    let provider = Arc::new(stub_provider(&mock, "the show"));
    let dir = tempfile::tempdir().expect("tmp");
    let (player, argv_file) = stage_recorder(dir.path());
    let state = state_for(dir.path(), &provider);
    std::fs::write(
        &state.config_path,
        format!(
            "external_player = {}\n",
            crate::stub_file::toml_quote(&player)
        ),
    )
    .expect("write config");

    play_external(&state, &play_args()).await.expect("plays");
    wait_for(&argv_file).await;

    let hsts = std::fs::read_to_string(&state.history_path).expect("history written");
    assert!(
        hsts.contains("the-show-77"),
        "history row must key on the provider slug; got: {hsts}"
    );
}

#[tokio::test]
async fn an_external_play_records_the_episode_the_user_played() {
    // On a show with a recap, episode 4 is slot 5. The row records the
    // app's own number, 4, marked as such: a slot read back through the
    // numbering sidecar named another episode once a later resolve
    // moved its one stamp.
    let mock = MockServer::start().await;
    let provider = Arc::new(stub_provider_with_a_recap(&mock, "the show"));
    let dir = tempfile::tempdir().expect("tmp");
    let (player, argv_file) = stage_recorder(dir.path());
    let state = state_for(dir.path(), &provider);
    std::fs::write(
        &state.config_path,
        format!(
            "external_player = {}\n",
            crate::stub_file::toml_quote(&player)
        ),
    )
    .expect("write config");

    let mut args = play_args();
    args.episode = "4".into();
    args.episode_count = Some(4);
    play_external(&state, &args).await.expect("plays");
    wait_for(&argv_file).await;

    let hsts = std::fs::read_to_string(&state.history_path).expect("history written");
    let ep_no = hsts.split_whitespace().next().expect("a history row");
    assert_eq!(ep_no, "4", "the row carries the episode played: {hsts}");
    assert!(
        hsts.contains("\tThe Show\tep:own"),
        "and marks it as the app's own number: {hsts}"
    );
}

/// The spawn is the watch. A player that cannot start — the binary is
/// missing, the path is wrong — leaves no history row and no
/// watched-at stamp, so the resume never points at an episode nobody
/// saw.
#[tokio::test]
async fn a_failed_spawn_records_no_watch() {
    let mock = MockServer::start().await;
    let provider = Arc::new(stub_provider(&mock, "the show"));
    let dir = tempfile::tempdir().expect("tmp");
    let state = state_for(dir.path(), &provider);
    std::fs::write(
        &state.config_path,
        format!(
            "external_player = {}\n",
            crate::stub_file::toml_quote(dir.path().join("no-such-player"))
        ),
    )
    .expect("write config");

    let err = play_external(&state, &play_args())
        .await
        .expect_err("the player cannot start");
    assert!(
        matches!(err, crate::error::AniError::PlayerSpawnFailed { .. }),
        "{err:?}"
    );
    assert!(
        !state.history_path.exists(),
        "no history row for a watch that never began"
    );
    assert_eq!(
        crate::commands::kitsu::watched_at_get(&state, &walked_key("the-show-77"))
            .expect("stamp read"),
        None
    );
}

/// A cached resolution is as much a watch as a fresh one once the
/// player has started: the row and the stamp are written then, keyed
/// on the cached show id, so the resume's latest-stamp choice sees
/// this watch and not the other provider's older row.
#[tokio::test]
async fn a_cached_external_play_records_the_watch_after_the_spawn() {
    let mock = MockServer::start().await;
    Mock::given(method("HEAD"))
        .and(path("/cached/master.m3u8"))
        .respond_with(ResponseTemplate::new(200))
        .mount(&mock)
        .await;
    let dir = tempfile::tempdir().expect("tmp");
    let (player, argv_file) = stage_recorder(dir.path());
    let state = state_for(dir.path(), &Arc::new(TableProvider::unreachable()));
    std::fs::write(
        &state.config_path,
        format!(
            "external_player = {}\ncache_resolutions = true\n",
            crate::stub_file::toml_quote(&player)
        ),
    )
    .expect("write config");
    let args = play_args();
    let key = crate::commands::play_resolution_cache::cache_key(
        &args.title,
        &args.mode,
        &args.episode,
        args.year,
        args.episode_count,
        args.subtype.as_deref(),
    );
    crate::commands::play_resolution_cache::put(
        &state.cache_pool,
        &key,
        &crate::commands::play_resolution_cache::CachedResolution {
            upstream_url: format!("{}/cached/master.m3u8", mock.uri()),
            referer: String::new(),
            media_kind: crate::proxy::MediaKind::Hls,
            show_id: walked_key("cached-show-9"),
            show_title: "Cached Show".into(),
            resolved_slot: Some(2),
            subtitles: Vec::new(),
            kitsu_id: None,
            versions: Vec::new(),
            version: None,
            played: None,
            former_episode: None,
            episode_unverified: false,
            origin: None,
        },
    );
    let before = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);

    play_external(&state, &args)
        .await
        .expect("plays from the cache");

    let argv = wait_for(&argv_file).await;
    assert!(
        argv.contains("/cached/master.m3u8"),
        "the cached URL reached the player: {argv}"
    );
    let hsts = std::fs::read_to_string(&state.history_path).expect("history written");
    assert!(
        hsts.contains("cached-show-9"),
        "the row keys on the cached show id: {hsts}"
    );
    let stamp = crate::commands::kitsu::watched_at_get(&state, &walked_key("cached-show-9"))
        .expect("stamp read")
        .expect("the watch is stamped once the player started");
    assert!(stamp >= before);
}

/// The handoff's row is only found by the Kitsu id when the show's
/// reverse mapping exists — the detail page resumes through it, and
/// when two providers have each left a row it is the stamps of the
/// MAPPED rows that decide. A play stamps the mapping on
/// mark-watched; a handoff has no mark-watched, so the spawn stamps
/// it, on the fresh path and the cached one alike.
#[tokio::test]
async fn an_external_play_persists_the_shows_kitsu_mapping() {
    let mock = MockServer::start().await;
    let provider = Arc::new(stub_provider(&mock, "the show"));
    let dir = tempfile::tempdir().expect("tmp");
    let (player, argv_file) = stage_recorder(dir.path());
    let state = state_for(dir.path(), &provider);
    std::fs::write(
        &state.config_path,
        format!(
            "external_player = {}\n",
            crate::stub_file::toml_quote(&player)
        ),
    )
    .expect("write config");
    let args = PlayArgs {
        kitsu_id: Some("42".into()),
        ..play_args()
    };

    play_external(&state, &args).await.expect("plays");
    wait_for(&argv_file).await;

    assert_eq!(
        crate::commands::kitsu::allmanga_kitsu_get(&state, &walked_key("the-show-77"))
            .expect("mapping read"),
        Some("42".into()),
        "the spawn persists the show's reverse mapping"
    );
    let resumed = crate::commands::history::history_by_kitsu(&state, "42")
        .expect("history read")
        .expect("the row is found by its Kitsu id");
    assert_eq!(resumed.id, walked_key("the-show-77"));
}

#[tokio::test]
async fn a_cached_external_play_persists_the_shows_kitsu_mapping() {
    let mock = MockServer::start().await;
    Mock::given(method("HEAD"))
        .and(path("/cached/master.m3u8"))
        .respond_with(ResponseTemplate::new(200))
        .mount(&mock)
        .await;
    let dir = tempfile::tempdir().expect("tmp");
    let (player, argv_file) = stage_recorder(dir.path());
    let state = state_for(dir.path(), &Arc::new(TableProvider::unreachable()));
    std::fs::write(
        &state.config_path,
        format!(
            "external_player = {}\ncache_resolutions = true\n",
            crate::stub_file::toml_quote(&player)
        ),
    )
    .expect("write config");
    let args = PlayArgs {
        kitsu_id: Some("42".into()),
        ..play_args()
    };
    let key = crate::commands::play_resolution_cache::cache_key(
        &args.title,
        &args.mode,
        &args.episode,
        args.year,
        args.episode_count,
        args.subtype.as_deref(),
    );
    crate::commands::play_resolution_cache::put(
        &state.cache_pool,
        &key,
        &crate::commands::play_resolution_cache::CachedResolution {
            upstream_url: format!("{}/cached/master.m3u8", mock.uri()),
            referer: String::new(),
            media_kind: crate::proxy::MediaKind::Hls,
            show_id: walked_key("cached-show-9"),
            show_title: "Cached Show".into(),
            resolved_slot: Some(2),
            subtitles: Vec::new(),
            kitsu_id: None,
            versions: Vec::new(),
            version: None,
            played: None,
            former_episode: None,
            episode_unverified: false,
            origin: None,
        },
    );

    play_external(&state, &args)
        .await
        .expect("plays from the cache");
    wait_for(&argv_file).await;

    assert_eq!(
        crate::commands::kitsu::allmanga_kitsu_get(&state, &walked_key("cached-show-9"))
            .expect("mapping read"),
        Some("42".into()),
        "a cached handoff persists the mapping too"
    );
}

/// The stamp and the mapping follow the row, never lead it. When the
/// history file cannot be written — a directory sits where it should
/// be, the state directory is full — the watch is not on disk, and a
/// stamp advanced anyway would make that unrecorded watch the latest
/// of the show's rows: the resume would pick this row's stale
/// episode over another provider's real one.
#[tokio::test]
async fn a_watch_whose_row_cannot_be_written_leaves_no_stamp_and_no_mapping() {
    let dir = tempfile::tempdir().expect("tmp");
    let state = state_for(dir.path(), &Arc::new(TableProvider::unreachable()));
    std::fs::create_dir_all(&state.history_path).expect("a directory where the file should be");
    let watch = crate::commands::play_native_record::Watch {
        show_id: walked_key("the-show-77"),
        title: "The Show".into(),
        ep_no: "3".into(),
    };
    crate::commands::play_native_record::record_watch(&state, &watch, Some("42")).await;
    assert_eq!(
        crate::commands::kitsu::watched_at_get(&state, &walked_key("the-show-77"))
            .expect("stamp read"),
        None,
        "a watch that never reached the file must not be stamped"
    );
    assert_eq!(
        crate::commands::kitsu::allmanga_kitsu_get(&state, &walked_key("the-show-77"))
            .expect("mapping read"),
        None,
        "nor mapped"
    );
}

/// The same watch with a writable file: row, stamp and mapping all
/// land.
#[tokio::test]
async fn a_watch_whose_row_is_written_is_stamped_and_mapped() {
    let dir = tempfile::tempdir().expect("tmp");
    let state = state_for(dir.path(), &Arc::new(TableProvider::unreachable()));
    let watch = crate::commands::play_native_record::Watch {
        show_id: walked_key("the-show-77"),
        title: "The Show".into(),
        ep_no: "3".into(),
    };
    crate::commands::play_native_record::record_watch(&state, &watch, Some("42")).await;
    let hsts = std::fs::read_to_string(&state.history_path).expect("history written");
    assert!(hsts.contains("the-show-77"), "{hsts}");
    assert!(
        crate::commands::kitsu::watched_at_get(&state, &walked_key("the-show-77"))
            .expect("stamp read")
            .is_some(),
        "the persisted watch is stamped"
    );
    assert_eq!(
        crate::commands::kitsu::allmanga_kitsu_get(&state, &walked_key("the-show-77"))
            .expect("mapping read")
            .as_deref(),
        Some("42")
    );
}

/// A handoff resolves its stream before its player starts, and the
/// user can remove the show from history while it resolves. The player
/// still opens — it was asked for — but the removal stands: the play
/// records no row, no stamp and no numbering for the show.
#[tokio::test]
async fn an_external_play_begun_before_the_show_was_removed_records_nothing() {
    let mock = MockServer::start().await;
    // Hold the resolve on its first request.
    let (hold, gate) = crate::held::gate();
    let provider = Arc::new(stub_provider(&mock, "the show").holding_searches(hold));
    let dir = tempfile::tempdir().expect("tmp");
    let (player, argv_file) = stage_recorder(dir.path());
    let state = std::sync::Arc::new(state_for(dir.path(), &provider));
    std::fs::write(
        &state.config_path,
        format!(
            "external_player = {}\n",
            crate::stub_file::toml_quote(&player)
        ),
    )
    .expect("write config");
    crate::history::upsert_and_write(
        &state.history_path,
        crate::history::HistoryEntry {
            ep_no: "1".into(),
            id: walked_key("the-show-77"),
            title: "The Show".into(),
            watched_at: None,
            kitsu_id: None,
            own_number: false,
        },
    )
    .expect("seed row");

    let mut play = {
        let state = std::sync::Arc::clone(&state);
        tokio::spawn(async move { play_external(&state, &play_args()).await })
    };
    tokio::select! {
        () = gate.asked() => {}
        ended = &mut play => panic!("the handoff ended before it was held: {ended:?}"),
    }
    assert!(
        crate::commands::history::history_delete(&state, &walked_key("the-show-77"))
            .expect("delete")
    );
    gate.release();
    play.await.expect("join").expect("plays");
    wait_for(&argv_file).await;

    assert!(
        crate::history::read_all(&state.history_path)
            .expect("rows")
            .is_empty(),
        "the removed show has no row"
    );
    assert_eq!(
        crate::commands::kitsu::watched_at_get(&state, &walked_key("the-show-77")).expect("stamp"),
        None
    );
    let offsets = std::fs::read_to_string(dir.path().join("ani-gui-offsets")).unwrap_or_default();
    assert!(!offsets.contains("the-show-77"), "nor numbering: {offsets}");
}

/// The handoff tries a cached stream before it resolves afresh, and
/// that check waits on the CDN. A show removed while it waits is
/// removed since the handoff began: the fresh resolve that follows a
/// dead cached stream stamps no numbering for it either.
#[tokio::test]
async fn an_external_play_whose_show_was_removed_during_the_cache_check_stamps_no_numbering() {
    let mock = MockServer::start().await;
    // The cached stream is dead, and says so once the removal is in.
    let (hold, gate) = crate::held::gate();
    Mock::given(method("HEAD"))
        .and(path("/cached/master.m3u8"))
        .respond_with(crate::held::Held::new(hold, ResponseTemplate::new(404)))
        .mount(&mock)
        .await;
    let provider = Arc::new(stub_provider(&mock, "the show"));
    let dir = tempfile::tempdir().expect("tmp");
    let (player, argv_file) = stage_recorder(dir.path());
    let state = std::sync::Arc::new(state_for(dir.path(), &provider));
    std::fs::write(
        &state.config_path,
        format!(
            "external_player = {}\ncache_resolutions = true\n",
            crate::stub_file::toml_quote(&player)
        ),
    )
    .expect("write config");
    let args = play_args();
    let key = crate::commands::play_resolution_cache::cache_key(
        &args.title,
        &args.mode,
        &args.episode,
        args.year,
        args.episode_count,
        args.subtype.as_deref(),
    );
    crate::commands::play_resolution_cache::put(
        &state.cache_pool,
        &key,
        &crate::commands::play_resolution_cache::CachedResolution {
            upstream_url: format!("{}/cached/master.m3u8", mock.uri()),
            referer: String::new(),
            media_kind: crate::proxy::MediaKind::Hls,
            show_id: walked_key("the-show-77"),
            show_title: "The Show".into(),
            resolved_slot: Some(2),
            subtitles: Vec::new(),
            kitsu_id: None,
            versions: Vec::new(),
            version: None,
            played: None,
            former_episode: None,
            episode_unverified: false,
            origin: None,
        },
    );
    crate::history::upsert_and_write(
        &state.history_path,
        crate::history::HistoryEntry {
            ep_no: "1".into(),
            id: walked_key("the-show-77"),
            title: "The Show".into(),
            watched_at: None,
            kitsu_id: None,
            own_number: false,
        },
    )
    .expect("seed row");

    let mut play = {
        let state = std::sync::Arc::clone(&state);
        tokio::spawn(async move { play_external(&state, &play_args()).await })
    };
    tokio::select! {
        () = gate.asked() => {}
        ended = &mut play => panic!("the handoff ended before it was held: {ended:?}"),
    }
    assert!(
        crate::commands::history::history_delete(&state, &walked_key("the-show-77"))
            .expect("delete")
    );
    gate.release();
    play.await.expect("join").expect("plays");
    let argv = wait_for(&argv_file).await;

    assert!(
        argv.contains("/x/master.m3u8"),
        "the fresh stream reached the player: {argv}"
    );
    let offsets = std::fs::read_to_string(dir.path().join("ani-gui-offsets")).unwrap_or_default();
    assert!(!offsets.contains("the-show-77"), "no numbering: {offsets}");
    assert!(
        crate::history::read_all(&state.history_path)
            .expect("rows")
            .is_empty(),
        "and no row"
    );
}

/// A stitched show whose two recaps between episodes 12 and 13 sit in
/// slots 13 ("12.5") and 14 ("12.75"), the second watched last.
fn two_recaps(state: &crate::app::AppState, upstream: &str, args: &PlayArgs) -> String {
    let show = walked_key("stitched-show-4");
    crate::commands::numbering_offset::put_display(state, &show, 0, 14, "12.75");
    let key = crate::commands::play_resolution_cache::cache_key(
        &args.title,
        &args.mode,
        &args.episode,
        args.year,
        args.episode_count,
        args.subtype.as_deref(),
    );
    crate::commands::play_resolution_cache::put(
        &state.cache_pool,
        &key,
        &crate::commands::play_resolution_cache::CachedResolution {
            upstream_url: format!("{upstream}/cached/master.m3u8"),
            referer: String::new(),
            media_kind: crate::proxy::MediaKind::Hls,
            show_id: show.clone(),
            show_title: "Stitched Show".into(),
            resolved_slot: Some(13),
            subtitles: Vec::new(),
            kitsu_id: None,
            played: Some("12.5".into()),
            former_episode: None,
            versions: Vec::new(),
            version: None,
            episode_unverified: false,
            origin: None,
        },
    );
    show
}

#[tokio::test]
async fn a_cached_external_play_of_one_recap_after_another_reads_back_as_the_one_played() {
    let mock = MockServer::start().await;
    Mock::given(method("HEAD"))
        .and(path("/cached/master.m3u8"))
        .respond_with(ResponseTemplate::new(200))
        .mount(&mock)
        .await;
    let dir = tempfile::tempdir().expect("tmp");
    let (player, argv_file) = stage_recorder(dir.path());
    let state = state_for(dir.path(), &Arc::new(TableProvider::unreachable()));
    std::fs::write(
        &state.config_path,
        format!(
            "external_player = {}\ncache_resolutions = true\n",
            crate::stub_file::toml_quote(&player)
        ),
    )
    .expect("write config");
    let mut args = play_args();
    args.episode = "12.5".into();
    let show = two_recaps(&state, &mock.uri(), &args);
    play_external(&state, &args)
        .await
        .expect("plays from the cache");
    wait_for(&argv_file).await;
    let listed = crate::commands::history::history_list(&state)
        .expect("list")
        .into_iter()
        .find(|e| e.id == show)
        .expect("row")
        .ep_no;
    assert_eq!(listed, "12.5");
}

#[tokio::test]
async fn a_mark_watched_of_one_recap_after_another_reads_back_as_the_one_watched() {
    // Through the route the player calls.
    use tower::ServiceExt as _;
    let dir = tempfile::tempdir().expect("tmp");
    let state = state_for(dir.path(), &Arc::new(TableProvider::unreachable()));
    let mut args = play_args();
    args.episode = "12.5".into();
    let show = two_recaps(&state, "http://127.0.0.1:1", &args);
    let router = crate::api::test_router(Arc::new(state.clone()));
    let response = router
        .oneshot(
            axum::http::Request::builder()
                .method("POST")
                .uri("/api/play/mark-watched")
                .header("content-type", "application/json")
                .body(axum::body::Body::from(
                    serde_json::to_vec(&serde_json::json!({
                        "title": args.title,
                        "episode": args.episode,
                        "mode": args.mode,
                        "episode_count": args.episode_count,
                    }))
                    .expect("json"),
                ))
                .expect("req"),
        )
        .await
        .expect("oneshot");
    assert!(response.status().is_success());
    let listed = crate::commands::history::history_list(&state)
        .expect("list")
        .into_iter()
        .find(|e| e.id == show)
        .expect("row")
        .ep_no;
    assert_eq!(listed, "12.5");
}

#[tokio::test]
async fn an_external_play_makes_the_row_its_own_again() {
    // A row a guessed card's play wrote on another listing notes the card
    // it came from; a later play of that row no guess asked for clears it.
    let mock = MockServer::start().await;
    let provider = Arc::new(stub_provider(&mock, "the show"));
    let dir = tempfile::tempdir().expect("tmp");
    let (player, argv_file) = stage_recorder(dir.path());
    let state = state_for(dir.path(), &provider);
    std::fs::write(
        &state.config_path,
        format!(
            "external_player = {}\n",
            crate::stub_file::toml_quote(&player)
        ),
    )
    .expect("write config");
    play_external(&state, &play_args()).await.expect("plays");
    wait_for(&argv_file).await;
    let row = crate::history::read_all(&state.history_path)
        .expect("rows")
        .into_iter()
        .find(|r| r.id.contains("the-show-77"))
        .expect("row")
        .id;
    crate::commands::guessed_from::record(&state, Some("hianime:other-card-1"), &row);
    assert!(crate::commands::guessed_from::all(&state)
        .expect("notes")
        .contains_key(&row));
    play_external(&state, &play_args())
        .await
        .expect("plays again");
    assert!(!crate::commands::guessed_from::all(&state)
        .expect("notes")
        .contains_key(&row));
}

/// The guessed card the handoffs below are asked from: a line of
/// another listing than the one its guess plays.
fn guessed_card() -> String {
    walked_key("the-show-2000-5")
}

/// `args` as a guessed Continue card's player sends them: the card's
/// row, and its guess named apart from the page's id.
fn guessed_args(row: &str, guess: &str) -> PlayArgs {
    PlayArgs {
        guess_row: Some(row.into()),
        card_row: None,
        guess_id: Some(guess.into()),
        ..play_args()
    }
}

/// The external player configured as the recorder, with the play cache
/// on when `cached`.
fn configure_player(state: &crate::app::AppState, player: &std::path::Path, cached: bool) {
    std::fs::write(
        &state.config_path,
        format!(
            "external_player = {}\ncache_resolutions = {cached}\n",
            crate::stub_file::toml_quote(player)
        ),
    )
    .expect("write config");
}

/// A cached stream for `args`, of the listing `show`, that a HEAD on
/// `mock` finds alive.
async fn cache_stream(
    state: &crate::app::AppState,
    mock: &MockServer,
    args: &PlayArgs,
    show: &str,
) {
    Mock::given(method("HEAD"))
        .and(path("/cached/master.m3u8"))
        .respond_with(ResponseTemplate::new(200))
        .mount(mock)
        .await;
    let key = crate::commands::play_resolution_cache::cache_key(
        &args.title,
        &args.mode,
        &args.episode,
        args.year,
        args.episode_count,
        args.subtype.as_deref(),
    );
    crate::commands::play_resolution_cache::put(
        &state.cache_pool,
        &key,
        &crate::commands::play_resolution_cache::CachedResolution {
            upstream_url: format!("{}/cached/master.m3u8", mock.uri()),
            referer: String::new(),
            media_kind: crate::proxy::MediaKind::Hls,
            show_id: show.into(),
            show_title: "The Show".into(),
            resolved_slot: Some(2),
            subtitles: Vec::new(),
            kitsu_id: None,
            versions: Vec::new(),
            version: None,
            played: None,
            former_episode: None,
            episode_unverified: false,
            origin: None,
        },
    );
}

/// The Kitsu id the history row `row` records.
fn recorded_id(state: &crate::app::AppState, row: &str) -> Option<String> {
    crate::history::read_all(&state.history_path)
        .expect("rows")
        .into_iter()
        .find(|r| r.id == row)
        .expect("the row is written")
        .kitsu_id
}

/// A guessed card's play that landed on another listing notes, beside
/// the row it wrote, the card it came from — in the player, and handed
/// to an external player alike. Without the note, Home's card stands
/// for the row the handoff wrote, and "Not this show?" corrects that
/// listing rather than the line the user clicked.
#[tokio::test]
async fn a_guessed_cards_external_play_of_another_listing_notes_the_card() {
    let mock = MockServer::start().await;
    let provider = Arc::new(stub_provider(&mock, "the show"));
    let dir = tempfile::tempdir().expect("tmp");
    let (player, argv_file) = stage_recorder(dir.path());
    let state = state_for(dir.path(), &provider);
    configure_player(&state, &player, false);

    play_external(&state, &guessed_args(&guessed_card(), "42"))
        .await
        .expect("plays");
    wait_for(&argv_file).await;

    let played = walked_key("the-show-77");
    assert_eq!(
        crate::commands::guessed_from::all(&state)
            .expect("notes")
            .get(&played),
        Some(&guessed_card()),
        "the row the handoff wrote names the card it came from"
    );
    assert_eq!(
        recorded_id(&state, &played),
        None,
        "another listing's row never takes the card's guess"
    );
}

#[tokio::test]
async fn a_guessed_cards_cached_external_play_of_another_listing_notes_the_card() {
    let mock = MockServer::start().await;
    let dir = tempfile::tempdir().expect("tmp");
    let (player, argv_file) = stage_recorder(dir.path());
    let state = state_for(dir.path(), &Arc::new(TableProvider::unreachable()));
    configure_player(&state, &player, true);
    let args = guessed_args(&guessed_card(), "42");
    let played = walked_key("cached-show-9");
    cache_stream(&state, &mock, &args, &played).await;

    play_external(&state, &args)
        .await
        .expect("plays from the cache");
    wait_for(&argv_file).await;

    assert_eq!(
        crate::commands::guessed_from::all(&state)
            .expect("notes")
            .get(&played),
        Some(&guessed_card()),
    );
}

/// A card no guess opened — a line the user named, played from Home —
/// notes the card beside the row its handoff wrote on another listing,
/// as a guessed card's does: Home's card then stands for the named line,
/// and keeps the way to change its show again.
#[tokio::test]
async fn a_named_cards_external_play_of_another_listing_notes_the_card() {
    let mock = MockServer::start().await;
    let provider = Arc::new(stub_provider(&mock, "the show"));
    let dir = tempfile::tempdir().expect("tmp");
    let (player, argv_file) = stage_recorder(dir.path());
    let state = state_for(dir.path(), &provider);
    configure_player(&state, &player, false);
    let args = PlayArgs {
        card_row: Some(guessed_card()),
        kitsu_id: Some("42".into()),
        ..play_args()
    };

    play_external(&state, &args).await.expect("plays");
    wait_for(&argv_file).await;

    assert_eq!(
        crate::commands::guessed_from::all(&state)
            .expect("notes")
            .get(&walked_key("the-show-77")),
        Some(&guessed_card()),
    );
}

/// A guessed card's handoff that landed on the card's own listing
/// records the card's guess on its row, as the same play in the player
/// does: the listing is the one the row was written by.
#[tokio::test]
async fn a_guessed_cards_external_play_of_its_own_listing_records_the_guess() {
    let mock = MockServer::start().await;
    let provider = Arc::new(stub_provider(&mock, "the show"));
    let dir = tempfile::tempdir().expect("tmp");
    let (player, argv_file) = stage_recorder(dir.path());
    let state = state_for(dir.path(), &provider);
    configure_player(&state, &player, false);
    let row = walked_key("the-show-77");

    play_external(&state, &guessed_args(&row, "42"))
        .await
        .expect("plays");
    wait_for(&argv_file).await;

    assert_eq!(recorded_id(&state, &row).as_deref(), Some("42"));
    assert!(
        !crate::commands::guessed_from::all(&state)
            .expect("notes")
            .contains_key(&row),
        "a play of the card's own row notes no other card"
    );
}

/// A row the user linked to a show while a guessed session was still
/// out keeps the link: the session's handoff records its guess only on
/// a row that records no other show.
#[tokio::test]
async fn a_guessed_cards_cached_external_play_keeps_the_show_the_row_records() {
    let mock = MockServer::start().await;
    let dir = tempfile::tempdir().expect("tmp");
    let (player, argv_file) = stage_recorder(dir.path());
    let state = state_for(dir.path(), &Arc::new(TableProvider::unreachable()));
    configure_player(&state, &player, true);
    let row = walked_key("cached-show-9");
    let args = guessed_args(&row, "42");
    cache_stream(&state, &mock, &args, &row).await;
    crate::history::upsert_and_write(
        &state.history_path,
        crate::history::HistoryEntry {
            ep_no: "1".into(),
            id: row.clone(),
            title: "The Show".into(),
            watched_at: Some(1),
            kitsu_id: Some("999".into()),
            own_number: true,
        },
    )
    .expect("the linked row");

    play_external(&state, &args)
        .await
        .expect("plays from the cache");
    wait_for(&argv_file).await;

    assert_eq!(recorded_id(&state, &row).as_deref(), Some("999"));
}

#[tokio::test]
async fn the_player_a_request_names_is_ignored_and_the_configured_one_runs() {
    // `/api/play/external` takes the show and the episode. A request
    // that also names a program, or the arguments to give it, names
    // nothing the backend reads: the player is the one configured in
    // Settings, and its arguments are built from the resolved stream.
    use axum::body::Body;
    use axum::http::Request;
    use std::os::unix::fs::PermissionsExt as _;
    use tower::ServiceExt as _;
    let mock = MockServer::start().await;
    let provider = Arc::new(stub_provider(&mock, "the show"));
    let dir = tempfile::tempdir().expect("tmp");
    let (player, argv_file) = stage_recorder(dir.path());
    let named_ran = dir.path().join("named-ran");
    let named = dir.path().join("named");
    std::fs::write(
        &named,
        format!("#!/bin/sh\ntouch '{}'\n", named_ran.display()),
    )
    .expect("write named");
    std::fs::set_permissions(&named, std::fs::Permissions::from_mode(0o755)).expect("chmod");
    let state = state_for(dir.path(), &provider);
    std::fs::write(
        &state.config_path,
        format!(
            "external_player = {}\n",
            crate::stub_file::toml_quote(&player)
        ),
    )
    .expect("write config");
    let body = serde_json::json!({
        "title": "the show",
        "episode": "2",
        "mode": "sub",
        "episode_count": 2,
        "player_command": named.display().to_string(),
        "binary": named.display().to_string(),
        "player_kind": "custom",
        "custom_args_template": "--evil {url}",
        "stream_url": "--script=/tmp/x.lua",
    });
    let response = crate::api::test_router(Arc::new(state))
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/play/external")
                .header("content-type", "application/json")
                .body(Body::from(body.to_string()))
                .expect("req"),
        )
        .await
        .expect("oneshot");
    assert!(response.status().is_success(), "{}", response.status());

    let argv = wait_for(&argv_file).await;
    assert!(
        argv.contains(&format!("{}/x/master.m3u8", mock.uri())),
        "the configured player gets the resolved stream; got: {argv}"
    );
    assert!(
        !argv.contains("--evil") && !argv.contains("--script"),
        "{argv}"
    );
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert!(
        !named_ran.exists(),
        "the program the request named must not run"
    );
}

/// megaplay.buzz's master for a dub episode: Japanese is the default.
const JAPANESE_DEFAULT: &str =
    include_str!("../../../tests/fixtures/hls/dual_audio_japanese_default.m3u8");

/// The CDN serves the dual-audio master at `at` on `mock`.
async fn serve_dual_audio(mock: &MockServer, at: &str) {
    Mock::given(method("GET"))
        .and(path(at))
        .respond_with(ResponseTemplate::new(200).set_body_string(JAPANESE_DEFAULT))
        .mount(mock)
        .await;
}

fn dub_args() -> PlayArgs {
    PlayArgs {
        mode: "dub".into(),
        ..play_args()
    }
}

/// A dub played in mpv from a master that marks Japanese the default
/// starts mpv on the English audio, which the master also carries.
#[tokio::test]
async fn a_fresh_dub_handoff_starts_the_player_on_the_dub() {
    let mock = MockServer::start().await;
    serve_dual_audio(&mock, "/x/master.m3u8").await;
    let provider = Arc::new(
        TableProvider::new()
            .hits(
                "the show",
                vec![BrowseHit {
                    slug: "the-show-77".into(),
                    title: "The Show".into(),
                    kind: None,
                    jname: None,
                }],
            )
            .listing(
                77,
                vec![
                    EpisodeRef {
                        id: 701,
                        number: 1,
                        number2: None,
                        former_tag: None,
                        title: None,
                    },
                    EpisodeRef {
                        id: 702,
                        number: 2,
                        number2: None,
                        former_tag: None,
                        title: None,
                    },
                ],
            )
            .stream(702, "dub", &format!("{}/x/master.m3u8", mock.uri())),
    );
    let dir = tempfile::tempdir().expect("tmp");
    let (player, argv_file) = stage_recorder(dir.path());
    let state = state_for(dir.path(), &provider);
    std::fs::write(
        &state.config_path,
        format!(
            "external_player = {}\n",
            crate::stub_file::toml_quote(&player)
        ),
    )
    .expect("write config");

    play_external(&state, &dub_args()).await.expect("plays");

    let argv = wait_for(&argv_file).await;
    assert!(argv.lines().any(|l| l == "--alang=en"), "{argv}");
}

/// The same from a cached row.
#[tokio::test]
async fn a_cached_dub_handoff_starts_the_player_on_the_dub() {
    let mock = MockServer::start().await;
    Mock::given(method("HEAD"))
        .and(path("/cached/master.m3u8"))
        .respond_with(ResponseTemplate::new(200))
        .mount(&mock)
        .await;
    serve_dual_audio(&mock, "/cached/master.m3u8").await;
    let dir = tempfile::tempdir().expect("tmp");
    let (player, argv_file) = stage_recorder(dir.path());
    let state = state_for(dir.path(), &Arc::new(TableProvider::unreachable()));
    std::fs::write(
        &state.config_path,
        format!(
            "external_player = {}\ncache_resolutions = true\n",
            crate::stub_file::toml_quote(&player)
        ),
    )
    .expect("write config");
    let args = dub_args();
    crate::commands::play_resolution_cache::put(
        &state.cache_pool,
        &args.resolution_key(),
        &crate::commands::play_resolution_cache::CachedResolution {
            upstream_url: format!("{}/cached/master.m3u8", mock.uri()),
            referer: String::new(),
            media_kind: crate::proxy::MediaKind::Hls,
            show_id: walked_key("cached-show-9"),
            show_title: "Cached Show".into(),
            resolved_slot: Some(2),
            subtitles: Vec::new(),
            kitsu_id: None,
            versions: Vec::new(),
            version: None,
            played: None,
            former_episode: None,
            episode_unverified: false,
            origin: None,
        },
    );

    play_external(&state, &args)
        .await
        .expect("plays from the cache");

    let argv = wait_for(&argv_file).await;
    assert!(argv.contains("/cached/master.m3u8"), "{argv}");
    assert!(argv.lines().any(|l| l == "--alang=en"), "{argv}");
}

/// Every write of the history refused: a folder at the name its new
/// copy is written under.
fn refuse_writes(state: &crate::app::AppState) -> std::path::PathBuf {
    let refused = state.history_path.with_file_name("history.new");
    std::fs::create_dir_all(refused.join("inside")).expect("the folder");
    refused
}

#[tokio::test]
async fn a_watch_the_history_refused_after_the_spawn_is_kept_to_try_again() {
    let mock = MockServer::start().await;
    let provider = Arc::new(stub_provider(&mock, "the show"));
    let dir = tempfile::tempdir().expect("tmp");
    let (player, argv_file) = stage_recorder(dir.path());
    let state = state_for(dir.path(), &provider);
    std::fs::write(
        &state.config_path,
        format!(
            "external_player = {}\n",
            crate::stub_file::toml_quote(&player)
        ),
    )
    .expect("write config");
    let refused = refuse_writes(&state);

    let token = play_external(&state, &play_args())
        .await
        .expect("plays")
        .expect("the watch handed back");
    wait_for(&argv_file).await;
    assert!(crate::commands::unsaved_watch::retry(&state, &token)
        .await
        .is_err());
    std::fs::remove_dir_all(&refused).expect("writes allowed");
    crate::commands::unsaved_watch::retry(&state, &token)
        .await
        .expect("recorded");
    let hsts = std::fs::read_to_string(&state.history_path).expect("history written");
    assert!(hsts.contains("the-show-77"), "{hsts}");
}

#[tokio::test]
async fn a_cached_watch_the_history_refused_after_the_spawn_is_kept_to_try_again() {
    let mock = MockServer::start().await;
    Mock::given(method("HEAD"))
        .and(path("/cached/master.m3u8"))
        .respond_with(ResponseTemplate::new(200))
        .mount(&mock)
        .await;
    let dir = tempfile::tempdir().expect("tmp");
    let (player, argv_file) = stage_recorder(dir.path());
    let state = state_for(dir.path(), &Arc::new(TableProvider::unreachable()));
    std::fs::write(
        &state.config_path,
        format!(
            "external_player = {}\ncache_resolutions = true\n",
            crate::stub_file::toml_quote(&player)
        ),
    )
    .expect("write config");
    let args = play_args();
    crate::commands::play_resolution_cache::put(
        &state.cache_pool,
        &crate::commands::play_resolution_cache::cache_key(
            &args.title,
            &args.mode,
            &args.episode,
            args.year,
            args.episode_count,
            args.subtype.as_deref(),
        ),
        &crate::commands::play_resolution_cache::CachedResolution {
            upstream_url: format!("{}/cached/master.m3u8", mock.uri()),
            referer: String::new(),
            media_kind: crate::proxy::MediaKind::Hls,
            show_id: walked_key("cached-show-9"),
            show_title: "Cached Show".into(),
            resolved_slot: Some(2),
            subtitles: Vec::new(),
            kitsu_id: None,
            versions: Vec::new(),
            version: None,
            played: None,
            former_episode: None,
            episode_unverified: false,
            origin: None,
        },
    );
    let refused = refuse_writes(&state);

    let token = play_external(&state, &args)
        .await
        .expect("plays from the cache")
        .expect("the watch handed back");
    wait_for(&argv_file).await;
    std::fs::remove_dir_all(&refused).expect("writes allowed");
    crate::commands::unsaved_watch::retry(&state, &token)
        .await
        .expect("recorded");
    let hsts = std::fs::read_to_string(&state.history_path).expect("history written");
    assert!(hsts.contains("cached-show-9"), "{hsts}");
}
