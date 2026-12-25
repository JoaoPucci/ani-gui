//! The subtitle rule of a play (section 4.6): the first source plays
//! unless it lacks the viewer's language and the next source has it.

use std::sync::{Arc, Mutex};

use super::fake::{ask, asked, log, pool, serve, show, Answer, Fake, Log, PLAY};
use super::*;
use crate::sources::notes;
use crate::sources::registry::ORDER;
use crate::sources::{Captions, SourceError};

const NEAR: f64 = 24.0 * 60.0;
const FAR: f64 = 85.0 * 60.0;

fn langs(length: f64, langs: &[&'static str]) -> Answer {
    Answer::Serve {
        length: Some(length),
        langs: langs.to_vec(),
    }
}

fn spot_of(id: SourceId) -> notes::Spot {
    notes::Spot {
        source: id,
        kitsu_id: "7".into(),
        audio: crate::sources::Audio::Sub,
        at: String::new(),
        episode: 1,
    }
}

fn seats(log: &Arc<Mutex<Log>>, answers: [Answer; 3]) -> Vec<Seat> {
    ORDER
        .iter()
        .zip(answers)
        .map(|(id, answer)| Fake::new(*id, answer, log).seat())
        .collect()
}

/// A play of episode 1 by a viewer whose app runs in Brazilian
/// Portuguese.
async fn play(pool: &SqlitePool, seats: &[Seat]) -> Played {
    let show = show();
    let ask = EpisodeAsk {
        captions: Captions {
            remembered: None,
            locale: "pt-BR".into(),
        },
        ..ask("1")
    };
    let asked = Asked {
        show: &show,
        ask: &ask,
        cx: PLAY,
        copies: Copies::FallBack,
    };
    run(pool, seats, &asked, &mut |_| {}).await.expect("served")
}

#[tokio::test]
async fn a_file_with_the_viewers_language_plays_and_nobody_else_is_asked() {
    let (pool, log) = (pool(), log());
    let seats = seats(
        &log,
        [
            langs(NEAR, &["en", "pt-BR"]),
            langs(NEAR, &["pt-BR"]),
            serve(None),
        ],
    );
    assert_eq!(play(&pool, &seats).await.source, ORDER[0]);
    assert_eq!(asked(&log), vec![ORDER[0]]);
}

#[tokio::test]
async fn the_next_source_with_the_language_plays_its_video_and_subtitles_together() {
    let (pool, log) = (pool(), log());
    let seats = seats(
        &log,
        [
            langs(NEAR, &["en"]),
            langs(NEAR, &["en", "pt-BR"]),
            serve(None),
        ],
    );
    let played = play(&pool, &seats).await;
    assert_eq!(played.source, ORDER[1]);
    // It passed its own length check near Kitsu's length: it holds its
    // episode alone, as the file it replaced did.
    assert!(played.alone);
    assert_eq!(played.served.subtitle_languages(), vec!["en", "pt-BR"]);
    let now = crate::sources::facts::now();
    assert_eq!(
        notes::read(&pool, &spot_of(ORDER[1])).subtitles(now),
        Some(&["en".to_string(), "pt-BR".to_string()][..]),
        "its list is kept as an episode note"
    );
}

#[tokio::test]
async fn the_next_source_that_plays_near_kitsus_length_keeps_no_join_for_its_file() {
    // Its source kept its file of 1 as holding 2 too, from a play that
    // measured it long: the file now measured near Kitsu's length holds
    // 1 alone, as one the length check takes does.
    let (pool, log) = (pool(), log());
    let scope = crate::sources::facts::ShowScope::new(ORDER[1], "7", crate::sources::Audio::Sub);
    crate::sources::joins::record(
        &pool,
        &scope,
        crate::sources::joins::Join {
            first: 1,
            last: 2,
            secs: 2_868,
            split: 1_440,
        },
    );
    let seats = seats(
        &log,
        [
            langs(NEAR, &["en"]),
            langs(NEAR, &["en", "pt-BR"]),
            serve(None),
        ],
    );
    let played = play(&pool, &seats).await;
    assert_eq!(played.source, ORDER[1]);
    assert!(crate::sources::joins::kept(&pool, &scope).is_empty());
    assert_eq!(
        crate::sources::joins::reaches(&pool, &scope, 1, played.alone),
        Some(1)
    );
}

#[tokio::test]
async fn a_next_source_without_the_language_leaves_the_first_playing() {
    let (pool, log) = (pool(), log());
    let seats = seats(
        &log,
        [langs(NEAR, &["en"]), langs(NEAR, &["es"]), serve(None)],
    );
    assert_eq!(play(&pool, &seats).await.source, ORDER[0]);
    assert_eq!(asked(&log), vec![ORDER[0], ORDER[1]]);
}

#[tokio::test]
async fn a_next_source_noted_without_the_language_is_not_asked() {
    let (pool, log) = (pool(), log());
    notes::note_subtitles(
        &pool,
        &spot_of(ORDER[1]),
        vec!["es".into()],
        crate::sources::facts::now(),
    );
    let seats = seats(
        &log,
        [langs(NEAR, &["en"]), langs(NEAR, &["pt-BR"]), serve(None)],
    );
    assert_eq!(play(&pool, &seats).await.source, ORDER[0]);
    assert_eq!(asked(&log), vec![ORDER[0]]);
}

#[tokio::test]
async fn the_source_with_a_list_is_never_asked_for_subtitles() {
    let (pool, log) = (pool(), log());
    let seats = seats(
        &log,
        [
            Answer::Fail(SourceError::NoSuchEpisode),
            langs(NEAR, &["en"]),
            langs(NEAR, &["pt-BR"]),
        ],
    );
    assert_eq!(play(&pool, &seats).await.source, ORDER[1]);
    assert_eq!(asked(&log), vec![ORDER[0], ORDER[1]]);
}

#[tokio::test]
async fn the_next_source_plays_only_under_its_own_length_check() {
    let (pool, log) = (pool(), log());
    let seats = seats(
        &log,
        [langs(NEAR, &["en"]), langs(FAR, &["pt-BR"]), serve(None)],
    );
    assert_eq!(play(&pool, &seats).await.source, ORDER[0]);
}

#[tokio::test]
async fn a_file_that_won_the_length_check_is_held_to_the_subtitle_rule_after_it() {
    // The first file is far, the second near and lacking the language,
    // the third is the source with a list: the second plays.
    let (pool, log) = (pool(), log());
    let seats = seats(
        &log,
        [
            langs(FAR, &["pt-BR"]),
            langs(NEAR, &["en"]),
            langs(NEAR, &["pt-BR"]),
        ],
    );
    let played = play(&pool, &seats).await;
    assert_eq!(played.source, ORDER[1]);
    assert_eq!(asked(&log), vec![ORDER[0], ORDER[1]]);
}

#[tokio::test]
async fn every_list_a_play_was_served_is_noted() {
    let (pool, log) = (pool(), log());
    let seats = seats(
        &log,
        [langs(NEAR, &["en", "pt-BR"]), serve(None), serve(None)],
    );
    play(&pool, &seats).await;
    let now = crate::sources::facts::now();
    assert_eq!(
        notes::read(&pool, &spot_of(ORDER[0])).subtitles(now),
        Some(&["en".to_string(), "pt-BR".to_string()][..])
    );
}

/// A play of episode 1 in `mode` with the captions choice `caption`
/// remembered for the show in that audio, asked as a play's request
/// asks the sources ([`crate::commands::play_sources::Request`]), by a
/// viewer whose app runs in Brazilian Portuguese.
async fn play_asked(
    pool: &SqlitePool,
    seats: &[Seat],
    mode: &'static str,
    caption: Option<&'static str>,
) -> Played {
    let show = show();
    let ask = crate::commands::play_sources::Request {
        kitsu: "7",
        title: "Show",
        aliases: &[],
        year: None,
        subtype: None,
        episode_count: None,
        mode,
        caption,
        locale: "pt-BR",
        quality: "720",
        class: crate::sources::RequestClass::ViewerPlay,
    }
    .wanted("1", None, Copies::FallBack)
    .ask;
    let asked = Asked {
        show: &show,
        ask: &ask,
        cx: PLAY,
        copies: Copies::FallBack,
    };
    run(pool, seats, &asked, &mut |_| {}).await.expect("served")
}

// Captions turned off want no language, in either audio: the first file
// plays as it is, whatever subtitles it has, and no other source is
// asked for its subtitles. A language turned on is looked for as it
// always was, in either audio.

#[tokio::test]
async fn a_dub_play_with_captions_off_plays_the_first_file_even_with_no_tracks() {
    let (pool, log) = (pool(), log());
    let seats = seats(
        &log,
        [langs(NEAR, &[]), langs(NEAR, &["pt-BR"]), serve(None)],
    );
    assert_eq!(
        play_asked(&pool, &seats, "dub", Some("off")).await.source,
        ORDER[0]
    );
    assert_eq!(asked(&log), vec![ORDER[0]]);
}

#[tokio::test]
async fn a_dub_play_with_captions_turned_on_switches_for_its_language() {
    let (pool, log) = (pool(), log());
    let seats = seats(
        &log,
        [langs(NEAR, &["en"]), langs(NEAR, &["es-419"]), serve(None)],
    );
    assert_eq!(
        play_asked(&pool, &seats, "dub", Some("es-419"))
            .await
            .source,
        ORDER[1]
    );
}

#[tokio::test]
async fn a_sub_play_with_captions_off_plays_the_first_file_without_the_apps_language() {
    let (pool, log) = (pool(), log());
    let seats = seats(
        &log,
        [langs(NEAR, &["en"]), langs(NEAR, &["pt-BR"]), serve(None)],
    );
    assert_eq!(
        play_asked(&pool, &seats, "sub", Some("off")).await.source,
        ORDER[0]
    );
    assert_eq!(asked(&log), vec![ORDER[0]]);
}

#[tokio::test]
async fn a_sub_play_with_a_language_switches_for_it() {
    let (pool, log) = (pool(), log());
    let seats = seats(
        &log,
        [langs(NEAR, &["en"]), langs(NEAR, &["es-419"]), serve(None)],
    );
    assert_eq!(
        play_asked(&pool, &seats, "sub", Some("es-419"))
            .await
            .source,
        ORDER[1]
    );
}
