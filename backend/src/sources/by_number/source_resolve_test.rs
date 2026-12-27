//! A source asked by number playing one episode, and how it reads the
//! site's "no".

use super::tests::{closed, open, page, pool, scope, set_now, show, source, Site, ENTRY, T0};
use crate::error::AniError;
use crate::sources::by_number::kept;
use crate::sources::health::{self, Health};
use crate::sources::registry::ORDER;
use crate::sources::{Audio, EpisodeAsk, Filing, RequestClass, Source, SourceError};

fn ask(episode: &str) -> EpisodeAsk {
    EpisodeAsk {
        episode: episode.into(),
        audio: Audio::Sub,
        quality: "best".into(),
        version: None,
        captions: crate::sources::contract::Captions::default(),
        budget: crate::sources::contract::Budget::default(),
    }
}

#[tokio::test]
async fn an_episode_the_site_has_is_served_and_what_it_showed_is_kept() {
    let site = Site::carrying(Audio::Sub, 1..=12);
    let pool = pool();
    let served = source(&site, &pool)
        .resolve(&page(), &show(Filing::Alone), &ask("5"))
        .await
        .expect("served");
    assert_eq!(served.stream, super::tests::stream(5));
    assert_eq!(site.asked(), vec![5]);
    assert_eq!(
        kept::reach(&pool, &scope(), ENTRY).map(|r| r.through),
        Some(5)
    );
    assert_eq!(kept::carried(&pool, &scope(), ENTRY, T0), Some(true));
}

#[tokio::test]
async fn a_shared_entrys_episode_is_asked_by_its_number_on_the_entry() {
    let site = Site::carrying(Audio::Sub, 1..=5);
    let pool = pool();
    let served = source(&site, &pool)
        .resolve(
            &page(),
            &show(Filing::Shared { lead: 2, count: 3 }),
            &ask("2"),
        )
        .await
        .expect("served");
    assert_eq!(served.stream, super::tests::stream(4));
    // Past the show's part: not its episode, and nothing asked.
    let past = source(&site, &pool)
        .resolve(
            &page(),
            &show(Filing::Shared { lead: 2, count: 3 }),
            &ask("4"),
        )
        .await;
    assert!(matches!(past, Err(SourceError::NoSuchEpisode)), "{past:?}");
    assert_eq!(site.asked(), vec![4]);
}

#[tokio::test]
async fn an_extra_or_a_named_copy_is_no_episode_here_and_nothing_is_asked() {
    let site = Site::carrying(Audio::Sub, 1..=12);
    let pool = pool();
    let s = source(&site, &pool);
    for asked in [
        ask("12.5"),
        ask("0"),
        EpisodeAsk {
            version: Some("uncut".into()),
            ..ask("3")
        },
    ] {
        let answer = s.resolve(&page(), &show(Filing::Alone), &asked).await;
        assert!(
            matches!(answer, Err(SourceError::NoSuchEpisode)),
            "{asked:?}: {answer:?}"
        );
    }
    assert_eq!(site.requests(), 0);
}

#[tokio::test]
async fn a_no_for_an_episode_with_nothing_kept_asks_the_first_episode_once() {
    // Carried: the episode alone is missing.
    let site = Site::carrying(Audio::Sub, 1..=4);
    let pool = pool();
    let answer = source(&site, &pool)
        .resolve(&page(), &show(Filing::Alone), &ask("7"))
        .await;
    assert!(
        matches!(answer, Err(SourceError::NoSuchEpisode)),
        "{answer:?}"
    );
    assert_eq!(site.asked(), vec![7, 1]);
    assert_eq!(kept::carried(&pool, &scope(), ENTRY, T0), Some(true));
    // Not carried: the first episode is missing too.
    let site = Site::carrying(Audio::Sub, []);
    let pool = super::tests::pool();
    let answer = source(&site, &pool)
        .resolve(&page(), &show(Filing::Alone), &ask("7"))
        .await;
    assert!(matches!(answer, Err(SourceError::NotCarried)), "{answer:?}");
    assert_eq!(site.asked(), vec![7, 1]);
    assert_eq!(kept::carried(&pool, &scope(), ENTRY, T0), Some(false));
}

#[tokio::test]
async fn a_no_for_the_first_episode_is_the_show_not_carried_in_one_request() {
    let site = Site::carrying(Audio::Sub, 2..=4);
    let pool = pool();
    let answer = source(&site, &pool)
        .resolve(&page(), &show(Filing::Alone), &ask("1"))
        .await;
    assert!(matches!(answer, Err(SourceError::NotCarried)), "{answer:?}");
    assert_eq!(site.asked(), vec![1]);
}

#[tokio::test]
async fn a_kept_fact_answers_the_no_without_a_second_request() {
    let site = Site::carrying(Audio::Sub, 1..=4);
    let pool = pool();
    kept::keep_carried(&pool, &scope(), ENTRY, true, T0);
    let s = source(&site, &pool);
    let answer = s.resolve(&page(), &show(Filing::Alone), &ask("7")).await;
    assert!(
        matches!(answer, Err(SourceError::NoSuchEpisode)),
        "{answer:?}"
    );
    assert_eq!(site.asked(), vec![7]);
    // And the "not there" just heard answers the next ask for an hour.
    let again = s.resolve(&page(), &show(Filing::Alone), &ask("7")).await;
    assert!(
        matches!(again, Err(SourceError::NoSuchEpisode)),
        "{again:?}"
    );
    assert_eq!(site.asked(), vec![7]);
    set_now(T0 + 3_600);
    let _ = s.resolve(&page(), &show(Filing::Alone), &ask("7")).await;
    assert_eq!(site.asked(), vec![7, 7]);
    set_now(T0);
}

#[tokio::test]
async fn a_kept_not_carried_answers_with_no_request_until_a_check_again() {
    let site = Site::carrying(Audio::Sub, 1..=4);
    let pool = pool();
    kept::keep_not_carried(&pool, &scope(), ENTRY, T0);
    let s = source(&site, &pool);
    let answer = s.resolve(&page(), &show(Filing::Alone), &ask("3")).await;
    assert!(matches!(answer, Err(SourceError::NotCarried)), "{answer:?}");
    assert_eq!(site.requests(), 0);
    let checked = s
        .resolve(
            &open(RequestClass::Recheck),
            &show(Filing::Alone),
            &ask("3"),
        )
        .await;
    assert!(checked.is_ok(), "{checked:?}");
    assert_eq!(site.asked(), vec![3]);
    assert_eq!(kept::carried(&pool, &scope(), ENTRY, T0), Some(true));
}

#[tokio::test]
async fn a_closed_site_plays_nothing_and_is_not_asked() {
    let site = Site::carrying(Audio::Sub, 1..=4);
    let pool = pool();
    let answer = source(&site, &pool)
        .resolve(&closed(), &show(Filing::Alone), &ask("3"))
        .await;
    assert!(
        matches!(answer, Err(SourceError::Inconclusive)),
        "{answer:?}"
    );
    assert_eq!(site.requests(), 0);
}

#[tokio::test]
async fn a_stream_its_cdn_fails_does_not_count_against_the_site() {
    let site = Site::carrying(Audio::Sub, 1..=4);
    *site.stream_fails.lock().unwrap() = Some(AniError::Upstream { status: 503 });
    let pool = pool();
    let s = source(&site, &pool);
    for _ in 0..3 {
        let answer = s.resolve(&page(), &show(Filing::Alone), &ask("3")).await;
        assert!(
            matches!(answer, Err(SourceError::Inconclusive)),
            "{answer:?}"
        );
    }
    assert_eq!(health::kept(&pool, ORDER[0]), Health::default());
    // The site did answer with a player: it has the episode.
    assert_eq!(
        kept::reach(&pool, &scope(), ENTRY).map(|r| r.through),
        Some(3)
    );
}

#[tokio::test]
async fn a_site_that_fails_a_play_counts_against_it() {
    let site = Site::down(AniError::DnsFailed {
        host: "site.invalid".into(),
    });
    let pool = pool();
    let answer = source(&site, &pool)
        .resolve(&page(), &show(Filing::Alone), &ask("3"))
        .await;
    assert!(
        matches!(answer, Err(SourceError::Unreachable(_))),
        "{answer:?}"
    );
    assert!(matches!(health::kept(&pool, ORDER[0]), Health::Down { .. }));
    let kept_rows: Vec<String> = super::tests::rows(&pool)
        .into_iter()
        .filter(|key| !key.starts_with(crate::cache::families::SOURCE_HEALTH))
        .collect();
    assert!(kept_rows.is_empty(), "{kept_rows:?}");
}

#[tokio::test]
async fn a_source_that_was_down_and_answers_is_up_again() {
    let site = Site::carrying(Audio::Sub, 1..=4);
    let pool = pool();
    health::record(
        &pool,
        ORDER[0],
        health::Outcome::Failed(health::Failure::AtOnce),
        T0 - 600,
    );
    source(&site, &pool)
        .resolve(&page(), &show(Filing::Alone), &ask("3"))
        .await
        .expect("served");
    assert_eq!(
        health::kept(&pool, ORDER[0]),
        Health::Up {
            since: T0,
            misses: 0,
            slow: 0
        }
    );
}

#[tokio::test]
async fn a_note_kept_at_an_old_place_on_the_entry_refuses_no_play_at_the_new() {
    // Its walk found the show's episode 3 missing while the show was
    // the entry's episodes 1 to 3. Kitsu then files another part
    // ahead of it: the show's episode 3 is the entry's sixth, which
    // the site has.
    let site = Site::carrying(Audio::Sub, (1..=2).chain(4..=6));
    let pool = pool();
    let s = source(&site, &pool);
    s.survey(
        &page(),
        &show(Filing::Shared { lead: 0, count: 3 }),
        Audio::Sub,
        crate::sources::Ceiling::Count(3),
    )
    .await
    .expect("surveyed");
    let moved = show(Filing::Shared { lead: 3, count: 3 });
    let served = s.resolve(&page(), &moved, &ask("3")).await;
    assert!(served.is_ok(), "{served:?}");
    assert_eq!(site.asked().last(), Some(&6));
}

#[tokio::test]
async fn a_note_kept_at_an_old_place_refuses_no_play_once_the_new_place_is_surveyed() {
    // At the old place, the show's episodes 1 to 4 were the entry's 1
    // to 4, and its walk found 3 and 4 missing. It moves two further
    // in; a page's check there sees the show's episode 4 (the entry's
    // sixth) and keeps it as carried. The show's episode 3 is now the
    // entry's fifth, which the site has.
    let site = Site::carrying(Audio::Sub, [1, 2, 5, 6]);
    let pool = pool();
    let s = source(&site, &pool);
    let count = crate::sources::Ceiling::Count(4);
    let before = show(Filing::Shared { lead: 0, count: 4 });
    s.survey(&page(), &before, Audio::Sub, count)
        .await
        .expect("surveyed");
    let moved = show(Filing::Shared { lead: 2, count: 4 });
    s.survey(&page(), &moved, Audio::Sub, count)
        .await
        .expect("surveyed");
    let served = s.resolve(&page(), &moved, &ask("3")).await;
    assert!(served.is_ok(), "{served:?}");
    assert_eq!(site.asked().last(), Some(&5));
}

#[tokio::test]
async fn a_note_answers_its_hour_after_whether_the_show_is_carried_has_lapsed() {
    // Finished, though the walk below is the one an airing show gets:
    // seen to 10, kept as carried for a day. Two days on, the reach
    // still stands and "carried" has lapsed; a walk from the reach
    // finds 11 and 12 missing, which writes no "carried". The notes it
    // wrote answer a play of 11 within their hour.
    let site = Site::carrying(Audio::Sub, 1..=10);
    let pool = pool();
    let s = source(&site, &pool);
    let airing = crate::sources::ShowQuery {
        status: Some("finished".into()),
        ..show(Filing::Alone)
    };
    s.survey(
        &page(),
        &airing,
        Audio::Sub,
        crate::sources::Ceiling::Hint(10),
    )
    .await
    .expect("surveyed");
    set_now(T0 + 2 * 24 * 3_600);
    s.survey(
        &page(),
        &airing,
        Audio::Sub,
        crate::sources::Ceiling::Hint(12),
    )
    .await
    .expect("surveyed");
    let asked = site.requests();
    let refused = s.resolve(&page(), &airing, &ask("11")).await;
    set_now(T0);
    assert!(
        matches!(refused, Err(SourceError::NoSuchEpisode)),
        "{refused:?}"
    );
    assert_eq!(site.requests(), asked, "the note answered");
}

#[tokio::test]
async fn a_note_answers_no_play_of_a_show_not_known_to_have_finished() {
    // A site can list an episode just aired before its stream works,
    // so a play of a show still airing asks again whatever was noted.
    for status in [Some("current"), Some("upcoming"), None] {
        let site = Site::carrying(Audio::Sub, 1..=4);
        let pool = pool();
        kept::keep_carried(&pool, &scope(), ENTRY, true, T0);
        let s = source(&site, &pool);
        let airing = crate::sources::ShowQuery {
            status: status.map(str::to_string),
            ..show(Filing::Alone)
        };
        let _ = s.resolve(&page(), &airing, &ask("7")).await;
        let again = s.resolve(&page(), &airing, &ask("7")).await;
        assert!(
            matches!(again, Err(SourceError::NoSuchEpisode)),
            "{again:?}"
        );
        assert_eq!(site.asked(), vec![7, 7], "{status:?}");
    }
}
