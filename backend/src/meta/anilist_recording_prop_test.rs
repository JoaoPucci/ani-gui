//! Properties of the grouping read's batch ([`Recording`]): asked
//! together, every MyAnimeList id reads exactly what its own page reads
//! — every media recording it, in AniList id order, none when none does
//! — whether a page holds it with others, several media record it, or
//! more media answer a chunk than a page holds. And ids no two media
//! share cost one page per fifty, and no single read; read as the
//! batch reads its pages, an id several media record costs no single
//! read either, since its page lists every one of them.
//!
//! Every strategy function returns a `BoxedStrategy` (see
//! `anilist_pages_prop_test.rs` for why).

use std::cell::RefCell;

use super::*;
use crate::meta::anilist_batch::{parse_page, parse_page_for, resolve, Space};
use crate::meta::anilist_pages::PAGE_CAP;
use proptest::prelude::*;

/// AniList's media as `(AniList id, the MAL id it records)`: MAL ids
/// from a small range, so that several media sometimes record one, and
/// some media record none.
fn media() -> BoxedStrategy<Vec<(u32, Option<u32>)>> {
    prop::collection::vec(prop::option::weighted(0.85, 1u32..60), 0..140)
        .prop_map(|mals| (1u32..).zip(mals).collect())
        .boxed()
}

/// [`media`] with no MAL id recorded by two media.
fn unshared() -> BoxedStrategy<Vec<(u32, Option<u32>)>> {
    media()
        .prop_map(|mut media| {
            let mut seen = std::collections::HashSet::new();
            for (_, mal) in &mut media {
                *mal = mal.filter(|m| seen.insert(*m));
            }
            media
        })
        .boxed()
}

/// The MAL ids the card checks ask about: past the media's range too.
fn asked() -> BoxedStrategy<Vec<u32>> {
    prop::collection::vec(1u32..90, 0..120).boxed()
}

/// AniList's page for `ids`, as it serves one: every media recording
/// one of them, cut past fifty.
fn page_body(media: &[(u32, Option<u32>)], ids: &[u32]) -> Vec<u8> {
    let found: Vec<serde_json::Value> = media
        .iter()
        .filter(|(_, mal)| mal.is_some_and(|m| ids.contains(&m)))
        .map(|(id, mal)| serde_json::json!({ "idMal": mal, "id": id }))
        .collect();
    let cut = found.len() > PAGE_CAP;
    let shown: Vec<_> = found.into_iter().take(PAGE_CAP).collect();
    serde_json::json!({ "data": { "Page": { "pageInfo": { "hasNextPage": cut }, "media": shown } } })
        .to_string()
        .into_bytes()
}

/// What one id's own read answers: every media recording it, in id
/// order.
fn alone(media: &[(u32, Option<u32>)], mal: u32) -> Vec<u32> {
    let mut ids: Vec<u32> = media
        .iter()
        .filter(|(_, m)| *m == Some(mal))
        .map(|(id, _)| *id)
        .collect();
    ids.sort_unstable();
    ids
}

/// What was asked of the stand-in.
#[derive(Debug, Clone, PartialEq)]
enum Sent {
    Page(Vec<u32>),
    Single(u32),
}

/// The batch's answers for `mals`, and what it sent.
fn run(media: &[(u32, Option<u32>)], mals: &[u32]) -> (Vec<Vec<u32>>, Vec<Sent>) {
    run_with(media, mals, |body, space| {
        parse_page(body, space, Recording::FIELDS, Recording::read)
    })
}

/// [`run`], with each page read as the batch reads it
/// ([`parse_page_for`]).
fn run_as_batch(media: &[(u32, Option<u32>)], mals: &[u32]) -> (Vec<Vec<u32>>, Vec<Sent>) {
    run_with(media, mals, parse_page_for::<Recording>)
}

type Parse = fn(
    &[u8],
    Space,
) -> crate::error::Result<
    crate::meta::anilist_pages::Page<crate::meta::anilist_batch::Keyed<Vec<u32>>>,
>;

fn run_with(
    media: &[(u32, Option<u32>)],
    mals: &[u32],
    parse: Parse,
) -> (Vec<Vec<u32>>, Vec<Sent>) {
    let wants: Vec<Want> = mals
        .iter()
        .map(|m| Want {
            mal: Some(*m),
            anilist: None,
        })
        .collect();
    let sent = RefCell::new(Vec::new());
    let got = tokio::runtime::Builder::new_current_thread()
        .build()
        .expect("a runtime")
        .block_on(resolve(
            &wants,
            |space, ids: Vec<u32>| {
                assert_eq!(space, Space::Mal, "no lookup is asked by AniList id");
                sent.borrow_mut().push(Sent::Page(ids.clone()));
                let body = page_body(media, &ids);
                async move { parse(&body, space) }
            },
            |want: Want| {
                let mal = want.mal.expect("every lookup names a MAL id");
                sent.borrow_mut().push(Sent::Single(mal));
                let answer = alone(media, mal);
                async move { Ok(answer) }
            },
        ));
    let got = got
        .into_iter()
        .map(|r| r.expect("no request failed"))
        .collect();
    (got, sent.into_inner())
}

proptest! {
    #[test]
    fn every_id_reads_what_its_own_page_reads(media in media(), mals in asked()) {
        let (got, _) = run(&media, &mals);
        for (mal, answer) in mals.iter().zip(got) {
            let mut answer = answer;
            answer.sort_unstable();
            prop_assert_eq!(answer, alone(&media, *mal), "MAL {}", mal);
        }
    }

    #[test]
    fn ids_no_two_media_share_cost_a_page_per_fifty_and_no_single(
        media in unshared(),
        mals in asked(),
    ) {
        let (_, sent) = run(&media, &mals);
        let distinct: std::collections::BTreeSet<u32> = mals.iter().copied().collect();
        prop_assert!(sent.iter().all(|s| matches!(s, Sent::Page(_))), "{:?}", sent);
        prop_assert_eq!(sent.len(), distinct.len().div_ceil(PAGE_CAP));
    }

    #[test]
    fn read_as_the_batch_reads_it_every_id_reads_its_own_answer(media in media(), mals in asked()) {
        let (got, _) = run_as_batch(&media, &mals);
        for (mal, answer) in mals.iter().zip(got) {
            prop_assert_eq!(answer, alone(&media, *mal), "MAL {}", mal);
        }
    }

    #[test]
    fn read_as_the_batch_reads_it_an_id_several_media_record_costs_no_single(
        media in media(),
        mals in asked(),
    ) {
        let (_, sent) = run_as_batch(&media, &mals);
        prop_assert!(sent.iter().all(|s| matches!(s, Sent::Page(_))), "{:?}", sent);
    }
}
