//! The copy a play takes: each answer is held against the copy its
//! step asked for and the copies the play holds to
//! ([`super::super::plan::taken`]).

use super::fake::{ask, asked, log, pool, serve, show, Answer, Fake, PLAY};
use super::*;
use crate::sources::notes;
use crate::sources::registry::ORDER;
use crate::sources::{Addressing, CopyServed, SourceError};

/// Kitsu's length for every episode of the show, in seconds.
const KITSU: f64 = 24.0 * 60.0;

fn by_number(i: usize) -> SourceId {
    let id = ORDER[i];
    assert_eq!(id.descriptor().addressing, Addressing::ByTrackerNumber);
    id
}

fn listing() -> SourceId {
    let id = ORDER[2];
    assert_eq!(id.descriptor().addressing, Addressing::ByOwnListing);
    id
}

fn numbered_spot(id: SourceId, episode: u32) -> notes::Spot {
    notes::Spot {
        source: id,
        kitsu_id: "7".into(),
        audio: crate::sources::Audio::Sub,
        at: String::new(),
        episode,
    }
}

/// The ask for `episode` in the uncensored copy.
fn uncensored(episode: &str) -> EpisodeAsk {
    EpisodeAsk {
        version: Some("uncensored".into()),
        ..ask(episode)
    }
}

/// A file of Kitsu's length served as the copy labelled `label`.
fn in_copy(label: &'static str) -> Answer {
    Answer::InCopy(label, Box::new(serve(Some(KITSU))))
}

async fn played(
    pool: &SqlitePool,
    seats: &[Seat],
    ask: &EpisodeAsk,
    copies: Copies,
) -> Result<Played, Unserved> {
    let show = show();
    let asked = Asked {
        show: &show,
        ask,
        cx: PLAY,
        copies,
    };
    run(pool, seats, &asked, &mut |_| {}).await
}

/// Both sources asked by number holding the episode, and the source
/// with a list of its own answering an ask for a named copy with
/// `named`.
fn three(log: &std::sync::Arc<std::sync::Mutex<super::fake::Log>>, named: Answer) -> Vec<Seat> {
    vec![
        Fake::new(by_number(0), serve(Some(KITSU)), log).seat(),
        Fake::new(by_number(1), serve(Some(KITSU)), log).seat(),
        Fake::new(listing(), serve(Some(KITSU)), log)
            .named(named)
            .seat(),
    ]
}

#[tokio::test]
async fn the_numbered_copy_served_for_a_named_one_plays_as_the_default_asked_once() {
    let (pool, log) = (pool(), log());
    let seats = three(&log, in_copy("standard"));
    let played = played(&pool, &seats, &uncensored("3"), Copies::FallBack)
        .await
        .expect("served");
    assert_eq!(played.source, listing());
    assert_eq!(played.which, Which::Default);
    // One resolve: the default copy the source served is not asked of
    // it again, nor of anyone else.
    assert_eq!(asked(&log), [listing()]);
}

#[tokio::test]
async fn the_named_copy_served_plays_as_asked() {
    let (pool, log) = (pool(), log());
    let seats = three(&log, in_copy("uncensored"));
    let played = played(&pool, &seats, &uncensored("3"), Copies::FallBack)
        .await
        .expect("served");
    assert_eq!((played.source, played.which), (listing(), Which::AsAsked));
    assert_eq!(asked(&log), [listing()]);
}

#[tokio::test]
async fn a_range_kept_to_its_named_copy_takes_no_other_and_notes_nothing() {
    let (pool, log) = (pool(), log());
    let seats = vec![Fake::new(listing(), serve(Some(KITSU)), &log)
        .named(in_copy("standard"))
        .seat()];
    assert_eq!(
        played(&pool, &seats, &uncensored("3"), Copies::KeepNamed).await,
        Err(Unserved::Unavailable)
    );
    assert_eq!(asked(&log), [listing()]);
    // The source has the episode, in another copy: nothing says it
    // does not.
    assert_eq!(
        notes::read(&pool, &numbered_spot(listing(), 3)),
        notes::Notes::default()
    );
}

#[tokio::test]
async fn a_range_in_the_numbered_copy_takes_no_other_and_notes_nothing() {
    let (pool, log) = (pool(), log());
    let seats = vec![Fake::new(listing(), in_copy("uncensored"), &log).seat()];
    assert_eq!(
        played(&pool, &seats, &ask("3"), Copies::KeepNumbered).await,
        Err(Unserved::Unavailable)
    );
    assert_eq!(asked(&log), [listing()]);
    // The source has the episode, in another copy: nothing says it
    // does not, nor what its file carries.
    assert_eq!(
        notes::read(&pool, &numbered_spot(listing(), 3)),
        notes::Notes::default()
    );
}

#[tokio::test]
async fn a_play_naming_no_copy_takes_the_copy_that_has_the_episode() {
    let (pool, log) = (pool(), log());
    let seats = vec![Fake::new(listing(), in_copy("uncensored"), &log).seat()];
    let played = played(&pool, &seats, &ask("3"), Copies::FallBack)
        .await
        .expect("served");
    assert_eq!((played.source, played.which), (listing(), Which::AsAsked));
}

#[tokio::test]
async fn another_copy_taken_for_a_play_naming_none_is_noted_nowhere_the_numbered_copy_is() {
    // The numbered copy lacks the episode and the source serves the
    // uncensored one. The numbered copy's notes do not describe it:
    // none is written of it.
    let (pool, log) = (pool(), log());
    let seats = vec![Fake::new(listing(), in_copy("uncensored"), &log).seat()];
    played(&pool, &seats, &ask("3"), Copies::FallBack)
        .await
        .expect("served");
    let kept = notes::read(&pool, &numbered_spot(listing(), 3));
    assert_eq!((kept.length(), kept.subtitles), (None, None));
}

#[tokio::test]
async fn another_copy_taken_for_a_play_naming_none_is_not_judged_by_the_numbered_copys_length() {
    // The numbered copy's file was measured far from Kitsu's length:
    // that is no measure of the uncensored file. Kitsu's length is the
    // numbered copy's, so the file plays unchecked, as a named copy's
    // does, and is counted nowhere.
    let (pool, log) = (pool(), log());
    notes::note_length(&pool, &numbered_spot(listing(), 3), FAR);
    let seats = vec![Fake::new(listing(), in_copy("uncensored"), &log).seat()];
    let played = played(&pool, &seats, &ask("3"), Copies::FallBack)
        .await
        .expect("served");
    assert_eq!((played.source, played.which), (listing(), Which::AsAsked));
    let counts = crate::sources::counts::kept(&pool, listing());
    assert_eq!(counts, crate::sources::counts::LengthCounts::default());
}

#[tokio::test]
async fn a_far_file_is_not_judged_by_another_copy_a_play_naming_none_was_served() {
    // The first source's numbered file is far from Kitsu's length. The
    // source with a list of its own lacks the standard copy's episode
    // and serves the uncensored one: no measure of the numbered file.
    let (pool, log) = (pool(), log());
    let seats = vec![
        Fake::new(by_number(0), serve(Some(FAR)), &log).seat(),
        Fake::new(by_number(1), Answer::Fail(SourceError::NoSuchEpisode), &log).seat(),
        Fake::new(listing(), in_copy("uncensored"), &log).seat(),
    ];
    let played = played(&pool, &seats, &ask("3"), Copies::FallBack)
        .await
        .expect("served");
    assert_eq!(played.source, by_number(0));
    let now = crate::sources::facts::now();
    assert!(!notes::read(&pool, &numbered_spot(by_number(0), 3)).bad(now));
    let counts = crate::sources::counts::kept(&pool, by_number(0));
    assert_eq!(
        (counts.far_alone, counts.far_confirmed, counts.far_lost),
        (1, 0, 0)
    );
}

/// The sources asked by number having nothing for the episode, and the
/// source with a list of its own answering an ask for a named copy with
/// `named`.
fn alone(log: &std::sync::Arc<std::sync::Mutex<super::fake::Log>>, named: Answer) -> Vec<Seat> {
    vec![
        Fake::new(by_number(0), Answer::Fail(SourceError::NoSuchEpisode), log).seat(),
        Fake::new(by_number(1), Answer::Fail(SourceError::NoSuchEpisode), log).seat(),
        Fake::new(listing(), serve(Some(KITSU)), log)
            .named(named)
            .seat(),
    ]
}

/// Twice Kitsu's length: far from it.
const FAR: f64 = 2.0 * KITSU;

#[tokio::test]
async fn a_numbered_file_noted_wrong_is_not_taken_for_a_named_copy() {
    let (pool, log) = (pool(), log());
    let now = crate::sources::facts::now();
    notes::note_bad(&pool, &numbered_spot(listing(), 3), now);
    let seats = alone(&log, in_copy("standard"));
    // The plan skips the source's numbered copy, noted as the wrong
    // file: served in place of the named one, it is not taken either.
    assert_eq!(
        played(&pool, &seats, &uncensored("3"), Copies::FallBack).await,
        Err(Unserved::Unavailable)
    );
    assert_eq!(asked(&log), [listing(), by_number(0), by_number(1)]);
}

#[tokio::test]
async fn a_far_file_taken_for_a_named_copy_is_not_confirmed_by_its_own_length() {
    let (pool, log) = (pool(), log());
    let far = Answer::InCopy("standard", Box::new(serve(Some(FAR))));
    let seats = alone(&log, far);
    let played = played(&pool, &seats, &uncensored("3"), Copies::FallBack)
        .await
        .expect("served");
    assert_eq!((played.source, played.which), (listing(), Which::Default));
    // Nobody else had the episode: the far file plays alone, and the
    // source's own numbered step is not asked to confirm it.
    let counts = crate::sources::counts::kept(&pool, listing());
    assert_eq!((counts.far_alone, counts.far_confirmed), (1, 0));
    assert_eq!(asked(&log), [listing(), by_number(0), by_number(1)]);
}

#[tokio::test]
async fn a_far_file_taken_for_a_named_copy_loses_to_a_near_one_and_is_noted_wrong() {
    let (pool, log) = (pool(), log());
    let far = Answer::InCopy("standard", Box::new(serve(Some(FAR))));
    let seats = three(&log, far);
    let played = played(&pool, &seats, &uncensored("3"), Copies::FallBack)
        .await
        .expect("served");
    assert_eq!(
        (played.source, played.which),
        (by_number(0), Which::Default)
    );
    let now = crate::sources::facts::now();
    assert!(notes::read(&pool, &numbered_spot(listing(), 3)).bad(now));
    assert_eq!(asked(&log), [listing(), by_number(0)]);
}

#[tokio::test]
async fn the_named_copy_served_for_the_numbered_one_is_taken_as_named() {
    // The ask for the named copy did not settle; asked for the
    // numbered copy, the source served the named one, which a range
    // starting on the named copy takes as that copy.
    for copies in [Copies::FallBack, Copies::KeepNumbered] {
        let (pool, log) = (pool(), log());
        let seats = vec![
            Fake::new(by_number(0), Answer::Fail(SourceError::NoSuchEpisode), &log).seat(),
            Fake::new(by_number(1), Answer::Fail(SourceError::NoSuchEpisode), &log).seat(),
            Fake::new(listing(), in_copy("uncensored"), &log)
                .named(Answer::Fail(SourceError::Inconclusive))
                .seat(),
        ];
        let played = played(&pool, &seats, &uncensored("3"), copies)
            .await
            .expect("served");
        assert_eq!(
            (played.source, played.which),
            (listing(), Which::AsAsked),
            "{copies:?}"
        );
        // The named copy's file is noted nowhere the numbered one's is.
        assert_eq!(
            notes::read(&pool, &numbered_spot(listing(), 3)).subtitles,
            None,
            "{copies:?}"
        );
    }
}

#[tokio::test]
async fn a_far_file_is_not_judged_by_a_file_of_another_copy() {
    // The ask for the named copy did not settle, and the first source
    // asked for the numbered copy served a far file. The source with a
    // list of its own, asked for the numbered copy next, served the
    // named one: it is no measure of the numbered file.
    let (pool, log) = (pool(), log());
    let seats = vec![
        Fake::new(by_number(0), serve(Some(FAR)), &log).seat(),
        Fake::new(by_number(1), Answer::Fail(SourceError::NoSuchEpisode), &log).seat(),
        Fake::new(listing(), in_copy("uncensored"), &log)
            .named(Answer::Fail(SourceError::Inconclusive))
            .seat(),
    ];
    let played = played(&pool, &seats, &uncensored("3"), Copies::FallBack)
        .await
        .expect("served");
    assert_eq!(
        (played.source, played.which),
        (by_number(0), Which::Default)
    );
    let now = crate::sources::facts::now();
    assert!(!notes::read(&pool, &numbered_spot(by_number(0), 3)).bad(now));
    let counts = crate::sources::counts::kept(&pool, by_number(0));
    assert_eq!((counts.far_alone, counts.far_lost), (1, 0));
}

#[test]
fn a_play_takes_what_the_copies_it_holds_to_allow() {
    use CopyServed::{Named, Numbered, Other};
    use Which::{AsAsked, Default};
    for (which, named, copies, copy, taken) in [
        // The copy a step asked for is taken as asked.
        (AsAsked, true, Copies::FallBack, Named, Some(AsAsked)),
        (AsAsked, true, Copies::KeepNamed, Named, Some(AsAsked)),
        (AsAsked, false, Copies::FallBack, Numbered, Some(AsAsked)),
        (Default, false, Copies::FallBack, Numbered, Some(Default)),
        // The numbered copy served for a named one is the default a
        // play falls to; a range kept to its named copy takes no other.
        (AsAsked, true, Copies::FallBack, Numbered, Some(Default)),
        (AsAsked, true, Copies::KeepNamed, Numbered, None),
        // Another copy for a named one is taken by none.
        (AsAsked, true, Copies::FallBack, Other, None),
        (AsAsked, true, Copies::KeepNamed, Other, None),
        // A play naming no copy takes the copy that has the episode.
        (AsAsked, false, Copies::FallBack, Other, Some(AsAsked)),
        (Default, false, Copies::FallBack, Other, Some(Default)),
        // A range in the numbered copy, or its first episode, takes the
        // copy named or the numbered one, and no other.
        (AsAsked, true, Copies::KeepNumbered, Named, Some(AsAsked)),
        (AsAsked, true, Copies::KeepNumbered, Numbered, Some(Default)),
        (AsAsked, true, Copies::KeepNumbered, Other, None),
        (
            AsAsked,
            false,
            Copies::KeepNumbered,
            Numbered,
            Some(AsAsked),
        ),
        (AsAsked, false, Copies::KeepNumbered, Other, None),
        (
            Default,
            false,
            Copies::KeepNumbered,
            Numbered,
            Some(Default),
        ),
        (Default, false, Copies::KeepNumbered, Other, None),
        // The named copy served for the numbered one is the named copy.
        (Default, false, Copies::FallBack, Named, Some(AsAsked)),
        (Default, false, Copies::KeepNumbered, Named, Some(AsAsked)),
    ] {
        assert_eq!(
            super::super::plan::taken(which, named, copies, copy),
            taken,
            "{which:?} named {named} holding {copies:?}, served {copy:?}"
        );
    }
}

#[test]
fn an_answer_is_read_for_the_copy_it_was_served_in() {
    let file =
        || crate::sources::Served::stood_in("https://a.test/3.m3u8".into(), None, Vec::new());
    // A source asked by number, or a show listed once: the numbered copy.
    assert_eq!(file().copy_served(None), CopyServed::Numbered);
    assert_eq!(file().copy_served(Some("uncensored")), CopyServed::Numbered);
    let standard = || file().in_copy("standard");
    assert_eq!(standard().copy_served(None), CopyServed::Numbered);
    assert_eq!(
        standard().copy_served(Some("uncensored")),
        CopyServed::Numbered
    );
    assert_eq!(standard().copy_served(Some("standard")), CopyServed::Named);
    let uncensored = || file().in_copy("uncensored");
    assert_eq!(
        uncensored().copy_served(Some("uncensored")),
        CopyServed::Named
    );
    assert_eq!(uncensored().copy_served(None), CopyServed::Other);
}
