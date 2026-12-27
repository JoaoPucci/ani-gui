//! The subtitle rule of a play (section 4.6): the first source plays
//! unless it lacks the viewer's language and the next source asked by
//! number, or else the source with a list of its own, has it.

use std::sync::{Arc, Mutex};

use super::fake::{
    ask, asked, captioned, captioned_url_of, log, pool, serve, show, Answer, Fake, Log, PLAY,
};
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
    // The source with a list holds no row with it either.
    let (pool, log) = (pool(), log());
    let seats = seats_rows(
        &log,
        [langs(NEAR, &["en"]), langs(NEAR, &["es"]), serve(None)],
        None,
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
    // The source with a list holds no row with it either.
    let seats = seats_rows(
        &log,
        [langs(NEAR, &["en"]), langs(NEAR, &["pt-BR"]), serve(None)],
        None,
    );
    assert_eq!(play(&pool, &seats).await.source, ORDER[0]);
    assert_eq!(asked(&log), vec![ORDER[0]]);
}

#[tokio::test]
async fn the_source_with_a_list_that_cannot_say_its_rows_is_asked_the_ordinary_way() {
    // The second source asked by number served a file without the
    // language, and none follows it: the source with a list is asked,
    // and with no rows to choose among it is asked as any play asks it.
    // Its file has the language and passes its length check.
    let (pool, log) = (pool(), log());
    let seats = seats(
        &log,
        [
            Answer::Fail(SourceError::NoSuchEpisode),
            langs(NEAR, &["en"]),
            langs(NEAR, &["pt-BR"]),
        ],
    );
    let played = play(&pool, &seats).await;
    assert_eq!(played.source, ORDER[2]);
    assert!(played.alone);
    assert_eq!(asked(&log), vec![ORDER[0], ORDER[1], ORDER[2]]);
    assert_eq!(captioned(&log), vec![ORDER[2]]);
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
    // and no site asked by number follows it: the third, the source
    // with a list, is asked for the language, and has it near.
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
    assert_eq!(played.source, ORDER[2]);
    assert_eq!(asked(&log), vec![ORDER[0], ORDER[1], ORDER[2]]);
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

// The source with a list of its own, asked for the language when
// neither source asked by number gave it. Its rows are chosen among by
// the language; a row whose page is the page by number of a site the
// play already asked, or knows lacks the language, is passed over. One
// ask, and only then.

/// The three sources answering `answers`, the source with a list answering an ask for
/// the language with `rows` ([`Fake::captioned`]).
fn seats_rows(log: &Arc<Mutex<Log>>, answers: [Answer; 3], rows: Option<Answer>) -> Vec<Seat> {
    ORDER
        .iter()
        .zip(answers)
        .map(|(id, answer)| {
            let fake = Fake::new(*id, answer, log);
            if id.descriptor().addressing == crate::sources::Addressing::ByOwnListing {
                fake.captioned(rows.clone()).seat()
            } else {
                fake.seat()
            }
        })
        .collect()
}

/// What the source with a list was told to pass over in its one ask for the language.
fn told(log: &Arc<Mutex<Log>>) -> Vec<SourceId> {
    let log = log.lock().expect("the log");
    assert_eq!(log.captioned.len(), 1, "{:?}", log.captioned);
    log.captioned[0].2.clone()
}

#[tokio::test]
async fn with_neither_site_asked_by_number_having_the_language_the_listed_row_with_it_plays() {
    let (pool, log) = (pool(), log());
    let seats = seats_rows(
        &log,
        [langs(NEAR, &["en"]), langs(NEAR, &["es"]), serve(None)],
        Some(langs(NEAR, &["en", "pt-BR"])),
    );
    let played = play(&pool, &seats).await;
    assert_eq!(played.source, ORDER[2]);
    assert_eq!(played.served.stream.url, captioned_url_of(ORDER[2], "1"));
    assert_eq!(played.served.subtitle_languages(), vec!["en", "pt-BR"]);
    assert!(played.alone, "it passed its own length check");
    // The source with a list was asked once, for the language, and not the ordinary
    // way; both sites asked by number had their copy, so their pages by
    // number are passed over.
    assert_eq!(asked(&log), vec![ORDER[0], ORDER[1]]);
    assert_eq!(told(&log), vec![ORDER[0], ORDER[1]]);
}

#[tokio::test]
async fn a_site_noted_without_the_language_is_not_asked_and_its_page_is_passed_over() {
    let (pool, log) = (pool(), log());
    notes::note_subtitles(
        &pool,
        &spot_of(ORDER[1]),
        vec!["es".into()],
        crate::sources::facts::now(),
    );
    let seats = seats_rows(
        &log,
        [langs(NEAR, &["en"]), langs(NEAR, &["pt-BR"]), serve(None)],
        Some(langs(NEAR, &["pt-BR"])),
    );
    assert_eq!(play(&pool, &seats).await.source, ORDER[2]);
    assert_eq!(asked(&log), vec![ORDER[0]]);
    assert_eq!(told(&log), vec![ORDER[0], ORDER[1]]);
}

#[tokio::test]
async fn a_next_site_failing_its_length_check_leaves_the_listed_source_to_ask() {
    let (pool, log) = (pool(), log());
    let seats = seats_rows(
        &log,
        [langs(NEAR, &["en"]), langs(FAR, &["pt-BR"]), serve(None)],
        Some(langs(NEAR, &["pt-BR"])),
    );
    assert_eq!(play(&pool, &seats).await.source, ORDER[2]);
    assert_eq!(told(&log), vec![ORDER[0], ORDER[1]]);
}

#[tokio::test]
async fn a_page_of_a_site_the_play_did_not_ask_is_not_passed_over() {
    // The second site asked by number cannot be asked now: the play
    // never had its copy, so a listed row embedding it is a candidate.
    let (pool, log) = (pool(), log());
    let mut seats = seats_rows(
        &log,
        [langs(NEAR, &["en"]), langs(NEAR, &["pt-BR"]), serve(None)],
        Some(langs(NEAR, &["pt-BR"])),
    );
    seats[1].usable = false;
    assert_eq!(play(&pool, &seats).await.source, ORDER[2]);
    assert_eq!(asked(&log), vec![ORDER[0]]);
    assert_eq!(told(&log), vec![ORDER[0]]);
}

#[tokio::test]
async fn when_no_source_has_the_language_the_first_file_plays_as_it_is() {
    // The listed rows hold none: the first file plays, its subtitles as
    // they are, and the player starts them by its own rule.
    let (pool, log) = (pool(), log());
    let seats = seats_rows(
        &log,
        [langs(NEAR, &["en"]), langs(NEAR, &["es"]), serve(None)],
        None,
    );
    let played = play(&pool, &seats).await;
    assert_eq!(played.source, ORDER[0]);
    assert_eq!(played.served.subtitle_languages(), vec!["en"]);
    assert!(played.alone);
    assert_eq!(captioned(&log), vec![ORDER[2]]);
}

#[tokio::test]
async fn when_the_listed_source_asked_plainly_lacks_it_too_the_first_file_plays() {
    let (pool, log) = (pool(), log());
    let seats = seats(
        &log,
        [
            langs(NEAR, &["en"]),
            langs(NEAR, &["es"]),
            langs(NEAR, &["fr"]),
        ],
    );
    assert_eq!(play(&pool, &seats).await.source, ORDER[0]);
    assert_eq!(asked(&log), vec![ORDER[0], ORDER[1], ORDER[2]]);
}

#[tokio::test]
async fn the_listed_file_with_the_language_plays_only_under_its_own_length_check() {
    let (pool, log) = (pool(), log());
    let seats = seats_rows(
        &log,
        [langs(NEAR, &["en"]), langs(NEAR, &["es"]), serve(None)],
        Some(langs(FAR, &["pt-BR"])),
    );
    assert_eq!(play(&pool, &seats).await.source, ORDER[0]);
    // The file measured far is not the listed source's file of the
    // episode as an ordinary play would have it: its length is not
    // noted as that source's.
    assert_eq!(notes::read(&pool, &spot_of(ORDER[2])).length(), None);
}

#[tokio::test]
async fn the_listed_source_serving_the_first_file_is_not_asked_again() {
    let (pool, log) = (pool(), log());
    let seats = seats_rows(
        &log,
        [
            Answer::Fail(SourceError::NoSuchEpisode),
            Answer::Fail(SourceError::NoSuchEpisode),
            langs(NEAR, &["en"]),
        ],
        Some(langs(NEAR, &["pt-BR"])),
    );
    assert_eq!(play(&pool, &seats).await.source, ORDER[2]);
    assert_eq!(asked(&log), vec![ORDER[0], ORDER[1], ORDER[2]]);
    assert!(captioned(&log).is_empty());
}

#[tokio::test]
async fn the_listed_source_asked_earlier_in_the_play_is_not_asked_again() {
    // The first file measured far, the second site had nothing, and
    // the listed source's file, asked to confirm the length, measured
    // far too: the first file stands. Its answer then stands for the
    // language as well, with no second ask.
    let (pool, log) = (pool(), log());
    let seats = seats_rows(
        &log,
        [
            langs(FAR, &["en"]),
            Answer::Fail(SourceError::NoSuchEpisode),
            langs(FAR, &["pt-BR"]),
        ],
        Some(langs(NEAR, &["pt-BR"])),
    );
    assert_eq!(play(&pool, &seats).await.source, ORDER[0]);
    assert_eq!(asked(&log), vec![ORDER[0], ORDER[1], ORDER[2]]);
    assert!(captioned(&log).is_empty());
}

#[tokio::test]
async fn with_no_listed_source_seated_the_first_file_plays() {
    let (pool, log) = (pool(), log());
    let seats: Vec<Seat> = seats_rows(
        &log,
        [langs(NEAR, &["en"]), langs(NEAR, &["es"]), serve(None)],
        Some(langs(NEAR, &["pt-BR"])),
    )
    .into_iter()
    .take(2)
    .collect();
    assert_eq!(play(&pool, &seats).await.source, ORDER[0]);
    assert!(captioned(&log).is_empty());
}

#[tokio::test]
async fn the_listed_source_that_cannot_be_asked_now_is_asked_with_its_site_closed() {
    let (pool, log) = (pool(), log());
    let mut seats = seats_rows(
        &log,
        [langs(NEAR, &["en"]), langs(NEAR, &["es"]), serve(None)],
        Some(langs(NEAR, &["pt-BR"])),
    );
    seats[2].usable = false;
    assert_eq!(play(&pool, &seats).await.source, ORDER[2]);
    let log = log.lock().expect("the log");
    assert_eq!(log.captioned.len(), 1);
    assert_eq!(log.captioned[0].1, crate::sources::SiteAccess::Closed);
}

#[tokio::test]
async fn captions_off_ask_the_listed_source_nothing_in_either_audio() {
    for mode in ["sub", "dub"] {
        let (pool, log) = (pool(), log());
        let seats = seats_rows(
            &log,
            [langs(NEAR, &["en"]), langs(NEAR, &["pt-BR"]), serve(None)],
            Some(langs(NEAR, &["pt-BR"])),
        );
        assert_eq!(
            play_asked(&pool, &seats, mode, Some("off")).await.source,
            ORDER[0]
        );
        assert_eq!(asked(&log), vec![ORDER[0]], "{mode}");
        assert!(captioned(&log).is_empty(), "{mode}");
    }
}

#[tokio::test]
async fn a_dub_play_with_a_language_turned_on_asks_the_listed_source_for_it() {
    let (pool, log) = (pool(), log());
    let seats = seats_rows(
        &log,
        [langs(NEAR, &["en"]), langs(NEAR, &["en"]), serve(None)],
        Some(langs(NEAR, &["es-419"])),
    );
    assert_eq!(
        play_asked(&pool, &seats, "dub", Some("es-419"))
            .await
            .source,
        ORDER[2]
    );
}

#[tokio::test]
async fn a_page_of_a_site_the_plan_skipped_as_the_wrong_file_is_passed_over() {
    // The second site's file of the episode is noted as the wrong one,
    // so the plan never asks it: its copy offers nothing new either.
    let (pool, log) = (pool(), log());
    notes::note_bad(&pool, &spot_of(ORDER[1]), crate::sources::facts::now());
    let seats = seats_rows(
        &log,
        [langs(NEAR, &["en"]), langs(NEAR, &["pt-BR"]), serve(None)],
        Some(langs(NEAR, &["pt-BR"])),
    );
    assert_eq!(play(&pool, &seats).await.source, ORDER[2]);
    assert_eq!(asked(&log), vec![ORDER[0]]);
    assert_eq!(told(&log), vec![ORDER[0], ORDER[1]]);
}

#[tokio::test]
async fn a_file_chosen_among_the_listed_rows_writes_nothing_of_the_listed_sources_own_file() {
    // The listed source kept its own file of 1 as holding 2 too. A file
    // chosen among its rows for the language is not that file: playing
    // near Kitsu's length, it plays alone, and what was kept of the
    // source's own file stays.
    let (pool, log) = (pool(), log());
    let scope = crate::sources::facts::ShowScope::new(ORDER[2], "7", crate::sources::Audio::Sub);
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
    let seats = seats_rows(
        &log,
        [langs(NEAR, &["en"]), langs(NEAR, &["es"]), serve(None)],
        Some(langs(NEAR, &["pt-BR"])),
    );
    let played = play(&pool, &seats).await;
    assert_eq!(played.source, ORDER[2]);
    assert!(played.alone);
    assert_eq!(crate::sources::joins::kept(&pool, &scope).len(), 1);
    let noted = notes::read(&pool, &spot_of(ORDER[2]));
    assert_eq!(noted.length(), None);
    assert_eq!(noted.subtitles(crate::sources::facts::now()), None);
}

#[tokio::test]
async fn a_page_of_a_site_the_plan_skipped_as_without_the_episode_is_passed_over() {
    // The second site was noted, within the hour, as not having the
    // episode, so the plan never asks it: its copy offers nothing new.
    let (pool, log) = (pool(), log());
    notes::note_not_there_spot(&pool, &spot_of(ORDER[1]), crate::sources::facts::now());
    let seats = seats_rows(
        &log,
        [langs(NEAR, &["en"]), langs(NEAR, &["pt-BR"]), serve(None)],
        Some(langs(NEAR, &["pt-BR"])),
    );
    assert_eq!(play(&pool, &seats).await.source, ORDER[2]);
    assert_eq!(asked(&log), vec![ORDER[0]]);
    assert_eq!(told(&log), vec![ORDER[0], ORDER[1]]);
}

#[tokio::test]
async fn the_listed_source_asked_the_ordinary_way_serving_another_copy_plays_it_unchecked() {
    // The listed source cannot say which rows it has, and asked the
    // ordinary way it serves the episode in a copy the play did not
    // number. Kitsu's length is the numbered copy's, no measure of that
    // file: far from it, the file with the language still plays.
    let (pool, log) = (pool(), log());
    let seats = vec![
        Fake::new(ORDER[0], langs(NEAR, &["en"]), &log).seat(),
        Fake::new(ORDER[1], langs(NEAR, &["es"]), &log).seat(),
        Fake::new(
            ORDER[2],
            Answer::InCopy("uncensored", Box::new(langs(FAR, &["pt-BR"]))),
            &log,
        )
        .seat(),
    ];
    assert_eq!(play(&pool, &seats).await.source, ORDER[2]);
}
