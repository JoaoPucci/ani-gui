//! The copy a play takes: each answer is held against the copy its
//! step asked for and the copies the play holds to
//! ([`super::super::plan::taken`]).

use super::fake::{ask, asked, log, pool, serve, show, Answer, Fake, PLAY};
use super::*;
use crate::sources::notes;
use crate::sources::registry::ORDER;
use crate::sources::{Addressing, CopyServed};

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
