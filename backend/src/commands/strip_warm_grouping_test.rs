//! With the video sources switch on, every card's check reads who is
//! filed on its show's MyAnimeList entry, and that read asks AniList
//! which media record the MAL id. The strip's warm asks it for the whole
//! strip at once, so the cards' checks find it kept: one page for the
//! strip, not one request per card. With the switch off nothing reads
//! it, and the warm asks nothing of it.

use super::*;
use crate::meta::anilist_streaming_eps_fake_test::FakeAniList;

/// The MAL ids of every grouping page AniList received, in order.
async fn grouping_pages(server: &wiremock::MockServer) -> Vec<Vec<u32>> {
    server
        .received_requests()
        .await
        .unwrap_or_default()
        .iter()
        .filter(|r| String::from_utf8_lossy(&r.body).contains("MediaIdsByMals"))
        .filter_map(|r| {
            let body: serde_json::Value = serde_json::from_slice(&r.body).ok()?;
            let vars = body.get("variables")?;
            let ids = vars.get("malIds").or_else(|| vars.get("idMals"))?;
            ids.as_array()?
                .iter()
                .map(|v| v.as_u64().and_then(|v| u32::try_from(v).ok()))
                .collect()
        })
        .collect()
}

fn switched(kitsu: &str, on: bool) -> crate::scratch::Scratch<std::sync::Arc<AppState>> {
    crate::offer::testing::state_switched(kitsu, on)
}

#[tokio::test]
async fn a_strip_warmed_with_the_switch_on_asks_its_shows_grouping_in_one_page() {
    let (ids, fake) = strip();
    let kitsu = serve(Kitsu, "GET").await;
    let anilist = serve(fake.clone(), "POST").await;
    let state = switched(&kitsu.uri(), true);
    let base = anilist.uri();
    warm_strip(&state, &ids, Some(&base)).await;
    assert_eq!(
        grouping_pages(&anilist).await,
        [(1..=10).collect::<Vec<u32>>()],
        "the strip's grouping in one page"
    );
    // Each card's check then finds its show's answer kept.
    for m in &fake.media {
        let mal = m.mal.expect("a MAL id");
        let got = crate::commands::anilist_ids::media_ids_recording_mal(&state, mal, Some(&base))
            .await
            .expect("answered");
        assert_eq!(got, recording(&fake, mal), "MAL {mal}");
    }
    assert_eq!(
        grouping_pages(&anilist).await.len(),
        1,
        "a card asked again"
    );
}

#[tokio::test]
async fn a_strip_warmed_with_the_switch_off_asks_no_grouping() {
    let (ids, fake) = strip();
    let kitsu = serve(Kitsu, "GET").await;
    let anilist = serve(fake, "POST").await;
    let state = switched(&kitsu.uri(), false);
    let base = anilist.uri();
    warm_strip(&state, &ids, Some(&base)).await;
    assert_eq!(grouping_pages(&anilist).await, Vec::<Vec<u32>>::new());
}

/// Every media `fake` lists as recording `mal`, in id order.
fn recording(fake: &FakeAniList, mal: u32) -> Vec<u32> {
    let mut ids: Vec<u32> = fake
        .media
        .iter()
        .filter(|m| m.mal == Some(mal))
        .map(|m| m.id)
        .collect();
    ids.sort_unstable();
    ids
}
