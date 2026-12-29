//! Property coverage for the walks' stop at a site they could not
//! reach: over any run of answers to a show's names, a walk asks no
//! name past the first the site refused the connection for, and its
//! verdict is the one the walk of every name gives when that name is
//! the last — what the walk of every name gave had the rest been
//! refused too.

use crate::commands::play_native_resolve::{resolve_native, NativeResolveRequest};
use crate::commands::play_native_walk::pick_native_walk;
use crate::error::AniError;
use crate::scraper::table_provider::{Answer, TableProvider};
use proptest::prelude::*;

use super::super::play_native_test_provider::{hits, scripted};

/// What the site answers for one of the show's names.
#[derive(Debug, Clone, Copy)]
enum Said {
    /// The clean no-results page.
    Miss,
    /// The transport failed after the site had the request.
    Dropped,
    /// A page the client could not read.
    Unreadable,
    /// The connection was refused: the request never reached the site.
    Refused,
    /// The show, under the name asked for, which the pick takes and
    /// the play plays.
    Found,
}

fn said() -> impl Strategy<Value = Said> {
    prop_oneof![
        Just(Said::Miss),
        Just(Said::Dropped),
        Just(Said::Unreadable),
        Just(Said::Refused),
        Just(Said::Found),
    ]
}

/// The name at `i`: no name contains another, so each search finds
/// only its own answer.
fn name(i: usize) -> String {
    format!("<n{i}>")
}

/// The site answering `answers`, one per name, every failure stamped
/// with `stamp`.
fn site(answers: &[Said], stamp: tokio::time::Instant) -> TableProvider {
    let mut table = scripted(&[]).stamped(stamp);
    for (i, said) in answers.iter().enumerate() {
        let needle = name(i);
        table = match said {
            Said::Miss => table,
            Said::Dropped => table.hits(&needle, Answer::fails(|| AniError::Network)),
            Said::Unreadable => table.hits(
                &needle,
                Answer::fails(|| AniError::ParseFailed {
                    detail: "not the search shape".into(),
                }),
            ),
            Said::Refused => table.refusing_connection(&needle),
            // Titled as the name it was asked for, the hit is one of
            // the entry's own titles, and the pick takes it.
            Said::Found => table.hits(&needle, hits(&[("the-show-77", needle.as_str())])),
        };
    }
    table
}

/// A walk's outcome, comparable: the show it took, or its verdict.
type Outcome = Result<String, (String, bool, bool, Option<tokio::time::Instant>)>;

fn outcome<T>(
    got: Result<T, crate::commands::play_native_resolve::NativeError>,
    slug: impl Fn(T) -> String,
) -> Outcome {
    got.map(slug).map_err(|ne| {
        (
            format!("{:?}", ne.error),
            ne.clean_miss,
            ne.refused_by_name,
            ne.failed_at,
        )
    })
}

/// The pick walk over the first `n` names of `answers`: its outcome,
/// and the names it asked.
async fn checked(
    answers: &[Said],
    n: usize,
    stamp: tokio::time::Instant,
) -> (Outcome, Vec<String>) {
    let table = site(&answers[..n], stamp);
    let alts: Vec<String> = (1..n).map(name).collect();
    let got = pick_native_walk(&table, &name(0), &alts, Some(3), None, None, None).await;
    (outcome(got, |p| p.hit.slug), table.searched())
}

/// The resolve walk for episode 2 over the first `n` names of
/// `answers`: its outcome, and the names it asked.
async fn played(answers: &[Said], n: usize, stamp: tokio::time::Instant) -> (Outcome, Vec<String>) {
    let table = site(&answers[..n], stamp);
    let alts: Vec<String> = (1..n).map(name).collect();
    let got = resolve_native(
        &table,
        NativeResolveRequest {
            title: &name(0),
            alt_titles: &alts,
            episode: "2",
            mode: "sub",
            quality: "best",
            wanted: crate::scraper::track_preference::Wanted::locale("en"),
            expected_count: Some(3),
            year: None,
            subtype: None,
            version: None,
            stamps_beside: None,
            tail: None,
            heard: None,
        },
        &mut |_| {},
    )
    .await;
    (outcome(got, |r| r.slug), table.searched())
}

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("runtime")
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(96))]

    /// Neither walk asks a name past the first that took the show or
    /// that the site refused the connection for, and each gives the
    /// verdict its walk over the names up to the refused one gives.
    #[test]
    fn a_walk_stops_at_the_first_refusal_with_the_verdict_it_would_have_ended_on(
        answers in proptest::collection::vec(said(), 1..7),
    ) {
        let stamp = tokio::time::Instant::now();
        let ends = answers
            .iter()
            .position(|s| matches!(s, Said::Found | Said::Refused))
            .map_or(answers.len(), |i| i + 1);
        let expected_asked: Vec<String> = (0..ends).map(name).collect();
        let refused_at = answers.iter().position(|s| matches!(s, Said::Refused));
        let up_to_refusal = refused_at.map_or(answers.len(), |i| i + 1);
        let rt = runtime();
        let (whole, asked) = rt.block_on(checked(&answers, answers.len(), stamp));
        let (cut, _) = rt.block_on(checked(&answers, up_to_refusal, stamp));
        prop_assert_eq!(&asked, &expected_asked, "the check asked {:?}", asked);
        prop_assert_eq!(whole, cut, "the check's verdict");
        let (whole, asked) = rt.block_on(played(&answers, answers.len(), stamp));
        let (cut, _) = rt.block_on(played(&answers, up_to_refusal, stamp));
        prop_assert_eq!(&asked, &expected_asked, "the play asked {:?}", asked);
        prop_assert_eq!(whole, cut, "the play's verdict");
    }
}
