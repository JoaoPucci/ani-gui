//! Grouping reads that arrive together share AniList's requests: a
//! burst of card checks, each asking which AniList media record its
//! show's MyAnimeList id, costs a page of ids rather than a request per
//! show, and each check still reads its own id's answer — the media
//! recording it, all of them when several do, none when none does.

use std::sync::Arc;

use wiremock::{Mock, MockServer, Request, ResponseTemplate};

use crate::app::AppState;

/// AniList's media, as `(AniList id, the MAL id it records)`: MAL 3 is
/// recorded by two media, and MAL 6 by none.
const MEDIA: [(u32, u32); 6] = [(101, 1), (102, 2), (103, 3), (203, 3), (104, 4), (105, 5)];

/// The MAL ids every page AniList received named, in the order it
/// received them; a single id's page names one.
fn named(requests: &[Request]) -> Vec<Vec<u32>> {
    requests
        .iter()
        .filter_map(|r| {
            let body: serde_json::Value = serde_json::from_slice(&r.body).ok()?;
            let vars = body.get("variables")?;
            let ids = vars.get("idMals").or_else(|| vars.get("malIds"))?;
            ids.as_array()?
                .iter()
                .map(|v| v.as_u64().and_then(|v| u32::try_from(v).ok()))
                .collect()
        })
        .collect()
}

/// AniList answering any by-MAL page from [`MEDIA`], the way it does.
struct Pages;

impl wiremock::Respond for Pages {
    fn respond(&self, request: &Request) -> ResponseTemplate {
        let Some(ids) = named(std::slice::from_ref(request)).pop() else {
            return ResponseTemplate::new(400);
        };
        let media: Vec<serde_json::Value> = MEDIA
            .iter()
            .filter(|(_, mal)| ids.contains(mal))
            .map(|(id, mal)| serde_json::json!({ "id": id, "idMal": mal }))
            .collect();
        ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "data": { "Page": { "pageInfo": { "hasNextPage": false }, "media": media } }
        }))
    }
}

async fn anilist() -> MockServer {
    let server = MockServer::start().await;
    Mock::given(wiremock::matchers::method("POST"))
        .respond_with(Pages)
        .mount(&server)
        .await;
    server
}

fn state() -> crate::scratch::Scratch<Arc<AppState>> {
    crate::offer::testing::state_switched("http://127.0.0.1:9", true)
}

/// What the grouping read answers for MAL `mal`.
fn recorded(mal: u32) -> Vec<u32> {
    MEDIA
        .iter()
        .filter(|(_, m)| *m == mal)
        .map(|(id, _)| *id)
        .collect()
}

#[tokio::test]
async fn card_checks_asking_together_share_a_page_and_each_reads_its_own_id() {
    let server = anilist().await;
    let s = state();
    let base = server.uri();
    let asks = (1..=6).map(|mal| {
        crate::meta::anilist_gate::in_background(super::media_ids_recording_mal(
            &s,
            mal,
            Some(&base),
        ))
    });
    let got = futures_util::future::join_all(asks).await;
    for (mal, answer) in (1..=6).zip(got) {
        assert_eq!(answer.expect("answered"), recorded(mal), "MAL {mal}");
    }
    let pages = named(&server.received_requests().await.unwrap_or_default());
    // The first goes out at once, alone; the others ride one page
    // behind it. MAL 3, which two media record, may be asked once more
    // alone, as a page's key several media answer is.
    let extra = pages.iter().filter(|p| p.as_slice() == [3]).count();
    assert!(
        pages.len() <= 2 + extra && extra <= 1,
        "six checks at once cost {pages:?}"
    );
    let mut asked: Vec<u32> = pages.into_iter().flatten().collect();
    asked.sort_unstable();
    asked.dedup();
    assert_eq!(asked, [1, 2, 3, 4, 5, 6], "every id is asked");
}

#[tokio::test]
async fn an_entry_two_media_record_is_answered_from_the_page_it_rode() {
    // A list's warm asks six shows together, one of them recorded by two
    // AniList media: the page lists both, so it answers that show too,
    // and nothing is asked again alone.
    let server = anilist().await;
    let s = state();
    let base = server.uri();
    let asks = (1..=6).map(|mal| {
        crate::meta::anilist_gate::in_background(super::media_ids_recording_mal(
            &s,
            mal,
            Some(&base),
        ))
    });
    let got = crate::meta::anilist_batch::gathered(futures_util::future::join_all(asks)).await;
    for (mal, answer) in (1..=6).zip(got) {
        assert_eq!(answer.expect("answered"), recorded(mal), "MAL {mal}");
    }
    let pages = named(&server.received_requests().await.unwrap_or_default());
    assert_eq!(
        pages,
        vec![vec![1, 2, 3, 4, 5, 6]],
        "six shows asked together cost {pages:?}"
    );
}
