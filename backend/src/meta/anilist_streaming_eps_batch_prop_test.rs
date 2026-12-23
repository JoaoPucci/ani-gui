//! Properties of the batched streaming-listing lookup ([`resolve`])
//! against an in-process stand-in for AniList ([`FakeAniList`]): every
//! show reads what its own single lookup would read; a show asked in a
//! page that failed reads the failure, never an empty listing; and a
//! set of shows no two media share costs one request per id space and
//! page of fifty; the pages carry the shows in the order they were
//! asked, so a show asked late never pushes one asked earlier into a
//! later page; and the shows a page lists are answered as that page
//! lands, not once every page has.
//!
//! Every strategy function returns a `BoxedStrategy` (see
//! `anilist_pages_prop_test.rs` for why).

use std::cell::RefCell;

use super::*;
use crate::meta::anilist_batch::resolve_each;
use crate::meta::anilist_pages::by_key;
use crate::meta::anilist_streaming_eps_fake_test::{Asked, FakeAniList, FakeMedia};
use proptest::prelude::*;

/// Media with AniList ids `1..=n`, each recording a MAL id drawn from a
/// small range so that several media sometimes record one.
fn fake() -> BoxedStrategy<FakeAniList> {
    prop::collection::vec(prop::option::weighted(0.8, 1u32..40), 0..70)
        .prop_map(|mals| FakeAniList {
            media: mals
                .into_iter()
                .zip(1u32..)
                .map(|(mal, id)| FakeMedia {
                    id,
                    mal,
                    listed: id % 3,
                })
                .collect(),
        })
        .boxed()
}

/// [`fake`] with no MAL id recorded by two media: the first media to
/// record one keeps it.
fn unshared_fake() -> BoxedStrategy<FakeAniList> {
    fake()
        .prop_map(|mut fake| {
            let mut seen = std::collections::HashSet::new();
            for m in &mut fake.media {
                m.mal = m.mal.filter(|x| seen.insert(*x));
            }
            fake
        })
        .boxed()
}

/// Shows as Kitsu maps them: ids drawn past the stand-in's range too, so
/// that some name media AniList does not have.
fn wants() -> BoxedStrategy<Vec<Want>> {
    prop::collection::vec(
        (
            prop::option::weighted(0.7, 1u32..50),
            prop::option::weighted(0.6, 1u32..90),
        )
            .prop_map(|(mal, anilist)| Want { mal, anilist }),
        0..80,
    )
    .boxed()
}

fn block_on<F: std::future::Future>(f: F) -> F::Output {
    tokio::runtime::Builder::new_current_thread()
        .build()
        .expect("a runtime")
        .block_on(f)
}

/// The stand-in's page for `ids` in `space`, as the real client reads it.
fn page_of(
    fake: &FakeAniList,
    space: Space,
    ids: &[u32],
) -> Page<(std::collections::HashMap<u32, StreamingListing>, Vec<u32>)> {
    let hit = |m: &FakeMedia| match space {
        Space::Mal => m.mal.filter(|x| ids.contains(x)),
        Space::AniList => Some(m.id).filter(|x| ids.contains(x)),
    };
    let found: Vec<(u32, StreamingListing)> = fake
        .media
        .iter()
        .filter_map(|m| hit(m).map(|k| (k, m.listing())))
        .collect();
    if found.len() > PAGE_CAP {
        Page::Cut
    } else {
        Page::Whole(by_key(found))
    }
}

/// Run [`resolve`] against `fake`, a page in `failing` failing; the
/// answers, and what was asked.
fn run(
    fake: &FakeAniList,
    wants: &[Want],
    failing: Option<Space>,
) -> (Vec<crate::error::Result<StreamingListing>>, Vec<Asked>) {
    let asked = RefCell::new(Vec::new());
    let got = block_on(resolve(
        wants,
        |space, ids: Vec<u32>| {
            asked.borrow_mut().push(match space {
                Space::Mal => Asked::PageByMal(ids.clone()),
                Space::AniList => Asked::PageById(ids.clone()),
            });
            let answer = if failing == Some(space) {
                Err(AniError::Upstream { status: 500 })
            } else {
                Ok(page_of(fake, space, &ids))
            };
            async move { answer }
        },
        |want: Want| {
            asked.borrow_mut().push(match want.mal {
                Some(mal) => Asked::ByMal(mal),
                None => Asked::ById(want.anilist.unwrap_or_default()),
            });
            let answer = Ok(fake.single_path(want.mal, want.anilist));
            async move { answer }
        },
    ));
    (got, asked.into_inner())
}

proptest! {
    #[test]
    fn every_show_reads_what_its_single_lookup_reads(fake in fake(), wants in wants()) {
        let (got, _) = run(&fake, &wants, None);
        prop_assert_eq!(got.len(), wants.len());
        for (w, answer) in wants.iter().zip(got) {
            prop_assert_eq!(answer.ok(), Some(fake.single_path(w.mal, w.anilist)), "{:?}", w);
        }
    }

    #[test]
    fn a_failed_page_fails_its_shows_and_only_them(
        fake in fake(),
        wants in wants(),
        by_mal in any::<bool>(),
    ) {
        let failing = if by_mal { Space::Mal } else { Space::AniList };
        let (got, _) = run(&fake, &wants, Some(failing));
        for (w, answer) in wants.iter().zip(got) {
            // A show is asked in the AniList-id page when it has no MAL
            // id, or AniList answered that it records none for it.
            let mal_listed = w.mal.is_some_and(|x| fake.media.iter().any(|m| m.mal == Some(x)));
            let in_failed = match failing {
                Space::Mal => w.mal.is_some(),
                Space::AniList => w.anilist.is_some() && !mal_listed,
            };
            if in_failed {
                prop_assert!(answer.is_err(), "{:?} read {:?}", w, answer);
            } else {
                prop_assert_eq!(answer.ok(), Some(fake.single_path(w.mal, w.anilist)), "{:?}", w);
            }
        }
    }

    #[test]
    fn shows_no_two_media_share_cost_one_request_per_space_and_page(
        fake in unshared_fake(),
        wants in wants(),
    ) {
        let (_, asked) = run(&fake, &wants, None);
        let pages = |n: usize| n.div_ceil(PAGE_CAP);
        let mals: std::collections::BTreeSet<u32> = wants.iter().filter_map(|w| w.mal).collect();
        let ids: std::collections::BTreeSet<u32> = wants.iter().filter_map(|w| w.anilist).collect();
        prop_assert!(
            asked.len() <= pages(mals.len()) + pages(ids.len()),
            "{} requests for {} MAL and {} AniList ids: {:?}", asked.len(), mals.len(), ids.len(), asked
        );
        prop_assert!(asked.iter().all(|a| matches!(a, Asked::PageByMal(_) | Asked::PageById(_))));
    }

    #[test]
    fn pages_carry_the_shows_in_the_order_they_were_asked(
        fake in unshared_fake(),
        wants in wants(),
    ) {
        let (_, asked) = run(&fake, &wants, None);
        let mut first_asked: Vec<u32> = Vec::new();
        for mal in wants.iter().filter_map(|w| w.mal) {
            if !first_asked.contains(&mal) {
                first_asked.push(mal);
            }
        }
        let paged: Vec<u32> = asked
            .iter()
            .filter_map(|a| match a { Asked::PageByMal(ids) => Some(ids.clone()), _ => None })
            .flatten()
            .collect();
        prop_assert_eq!(&paged, &first_asked);
        // The AniList-id pages hold the shows asked by AniList id — those
        // with no MAL id, or whose MAL id AniList records no media for —
        // each where it was first asked among them.
        let by_mal_listed = |w: &Want| w.mal.is_some_and(|x| fake.media.iter().any(|m| m.mal == Some(x)));
        let at = |id: u32| {
            wants
                .iter()
                .filter(|w| !by_mal_listed(w))
                .position(|w| w.anilist == Some(id))
        };
        let by_id: Vec<Option<usize>> = asked
            .iter()
            .filter_map(|a| match a { Asked::PageById(ids) => Some(ids.clone()), _ => None })
            .flatten()
            .map(at)
            .collect();
        prop_assert!(by_id.windows(2).all(|w| w[0] < w[1]), "{:?}", by_id);
    }
}

/// What happened, in order: a page asked, or a show answered.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Event {
    Page(Space),
    Answered(usize),
}

/// Run [`resolve_each`] against `fake`; what happened, in order.
fn events(fake: &FakeAniList, wants: &[Want]) -> Vec<Event> {
    let seen = RefCell::new(Vec::new());
    block_on(resolve_each(
        wants,
        |space, ids: Vec<u32>| {
            seen.borrow_mut().push(Event::Page(space));
            let answer = Ok(page_of(fake, space, &ids));
            async move { answer }
        },
        |want: Want| {
            let answer = Ok(fake.single_path(want.mal, want.anilist));
            async move { answer }
        },
        |i, _| seen.borrow_mut().push(Event::Answered(i)),
    ));
    seen.into_inner()
}

/// Media each recording its own MAL id, `1..=n`, enough for several
/// pages.
fn wide_fake() -> BoxedStrategy<FakeAniList> {
    (0u32..130)
        .prop_map(|n| FakeAniList {
            media: (1..=n)
                .map(|id| FakeMedia {
                    id,
                    mal: Some(id),
                    listed: id % 3,
                })
                .collect(),
        })
        .boxed()
}

/// Shows by MAL id, past the stand-in's range too, enough for several
/// pages.
fn many_wants() -> BoxedStrategy<Vec<Want>> {
    prop::collection::vec(
        (1u32..160).prop_map(|mal| Want {
            mal: Some(mal),
            anilist: None,
        }),
        0..170,
    )
    .boxed()
}

proptest! {
    #[test]
    fn a_pages_shows_are_answered_before_the_next_page_is_asked(
        fake in wide_fake(),
        wants in many_wants(),
    ) {
        let seen = events(&fake, &wants);
        // Each MAL page's place among the events, and each show's answer's.
        let mal_pages: Vec<usize> = seen
            .iter()
            .enumerate()
            .filter(|(_, e)| **e == Event::Page(Space::Mal))
            .map(|(at, _)| at)
            .collect();
        let answered_at = |i: usize| seen.iter().position(|e| *e == Event::Answered(i));
        let mut first_asked: Vec<u32> = Vec::new();
        for mal in wants.iter().filter_map(|w| w.mal) {
            if !first_asked.contains(&mal) {
                first_asked.push(mal);
            }
        }
        for (i, w) in wants.iter().enumerate() {
            // A show the stand-in lists by its MAL id is answered by its
            // page, before the page after it is asked.
            let Some(mal) = w.mal.filter(|x| fake.media.iter().any(|m| m.mal == Some(*x))) else {
                continue;
            };
            let page = first_asked.iter().position(|x| *x == mal).unwrap_or_default() / PAGE_CAP;
            if let Some(next) = mal_pages.get(page + 1) {
                let at = answered_at(i);
                prop_assert!(at.is_some_and(|at| at < *next), "show {} answered at {:?}, page {} asked at {}", i, at, page + 1, next);
            }
        }
    }
}

/// Fifty-one shows, all listed: the first fifty are answered before the
/// second page is asked, and the last after it.
#[test]
fn the_first_pages_shows_are_answered_before_the_second_page_is_asked() {
    let fake = FakeAniList {
        media: (1..=(PAGE_CAP as u32 + 1))
            .map(|id| FakeMedia {
                id,
                mal: Some(id),
                listed: 1,
            })
            .collect(),
    };
    let wants: Vec<Want> = (1..=(PAGE_CAP as u32 + 1))
        .map(|mal| Want {
            mal: Some(mal),
            anilist: None,
        })
        .collect();
    let seen = events(&fake, &wants);
    let second = seen
        .iter()
        .enumerate()
        .filter(|(_, e)| **e == Event::Page(Space::Mal))
        .nth(1)
        .map(|(at, _)| at)
        .expect("a second page");
    for i in 0..PAGE_CAP {
        let at = seen.iter().position(|e| *e == Event::Answered(i));
        assert!(
            at.is_some_and(|at| at < second),
            "show {i} answered at {at:?}"
        );
    }
    let last = seen.iter().position(|e| *e == Event::Answered(PAGE_CAP));
    assert!(last.is_some_and(|at| at > second));
}

/// A page of fifty carries the first fifty shows asked, whatever their
/// MAL ids: the one asked last waits for the second page, never one
/// asked before it.
#[test]
fn the_first_page_carries_the_first_fifty_shows_asked() {
    let fake = FakeAniList { media: Vec::new() };
    let wants: Vec<Want> = (0..=PAGE_CAP as u32)
        .map(|i| Want {
            mal: Some(1_000 - i),
            anilist: None,
        })
        .collect();
    let (_, asked) = run(&fake, &wants, None);
    let first = (0..PAGE_CAP as u32).map(|i| 1_000 - i).collect::<Vec<_>>();
    assert_eq!(asked.first(), Some(&Asked::PageByMal(first)));
    assert_eq!(
        asked.get(1),
        Some(&Asked::PageByMal(vec![1_000 - PAGE_CAP as u32]))
    );
}
