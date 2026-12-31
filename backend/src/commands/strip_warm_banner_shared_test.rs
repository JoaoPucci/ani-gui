//! A show's banner lookup in flight is shared within an app state, and
//! never across two. A held-back fill's retry runs on a copy of the
//! state (`held_fill`), which shares the state's cache and its clients:
//! the retry takes the answer of its original's lookup already out, and
//! a page never waits on a lookup the retry leads.

use super::*;

/// The warm's banner lookup of a show is out on the app state, and a
/// held-back detail's retry reads the same show's detail on a copy of
/// the state: AniList is asked for the banner once.
#[tokio::test]
async fn a_retry_on_a_copy_of_the_state_joins_its_originals_banner_lookup() {
    let (ids, fake) = strip();
    let ids = &ids[..1];
    let kitsu = serve(Kitsu, "GET").await;
    let anilist = wiremock::MockServer::start().await;
    let (hold, held) = crate::held::gate();
    wiremock::Mock::given(wiremock::matchers::method("POST"))
        .respond_with(HeldBanners(hold, fake.clone()))
        .mount(&anilist)
        .await;
    let state = state_with_kitsu_at(&kitsu.uri());
    let copy: AppState = AppState::clone(&state);
    let base = anilist.uri();

    let warm = warm_strip(&state, ids, Some(&base));
    let retry = async {
        // The warm's banner lookup is out, and held at AniList.
        held.asked().await;
        // Run as the retry runs it, at a retry's rank.
        let read = crate::meta::anilist_gate::as_retry(
            crate::commands::kitsu::kitsu_anime_detail_with_anilist_base(
                &copy,
                &ids[0],
                Some(&base),
            ),
        );
        tokio::pin!(read);
        // The retry's banner lookup joins the warm's, or, after as long
        // as the held helpers give a waiter to come (30 s), the gate is
        // let go and whatever the retry sent AniList is counted below.
        let came = async {
            let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
            while crate::commands::anilist_banner_fill::sharing(&state, &ids[0], Some(&base)) != 1
                && tokio::time::Instant::now() < deadline
            {
                tokio::time::sleep(Duration::from_millis(2)).await;
            }
        };
        tokio::select! {
            detail = &mut read => {
                held.release();
                return detail;
            }
            () = came => {}
        }
        held.release();
        read.await
    };
    let ((), detail) = tokio::join!(warm, retry);

    assert_eq!(
        detail
            .expect("the retry's detail")
            .cover_image
            .and_then(|c| c.original),
        fake.media[0].banner()
    );
    assert_eq!(
        asked_for_banners(&anilist).await.len(),
        1,
        "the retry asked AniList again for the banner its original was fetching: {:?}",
        asked_for_banners(&anilist).await
    );
}

/// Kitsu answering as [`Kitsu`] does, once the test lets it.
struct HeldKitsu(crate::held::Hold);

impl wiremock::Respond for HeldKitsu {
    fn respond(&self, request: &wiremock::Request) -> wiremock::ResponseTemplate {
        self.0.wait_blocking();
        kitsu_answer(request, &[])
    }
}

/// Two app states looking up one show's banner at once each ask on
/// their own, and neither waits for the other: a lookup in flight is
/// shared within a state, never across two. One state's lookup is held
/// at its Kitsu, before it reaches AniList; the other's must be
/// answered meanwhile.
#[tokio::test]
async fn two_states_looking_up_one_banner_at_once_do_not_wait_on_each_other() {
    let (ids, fake) = strip();
    let held_kitsu = wiremock::MockServer::start().await;
    let free_kitsu = serve(Kitsu, "GET").await;
    let anilist = serve(fake.clone(), "POST").await;
    let (hold, gate) = crate::held::gate();
    wiremock::Mock::given(wiremock::matchers::method("GET"))
        .respond_with(HeldKitsu(hold))
        .mount(&held_kitsu)
        .await;
    let held = state_with_kitsu_at(&held_kitsu.uri());
    let free = state_with_kitsu_at(&free_kitsu.uri());
    let base = anilist.uri();

    let first = crate::commands::anilist_banner_fill::banner_for_show(&held, &ids[0], Some(&base));
    let second = async {
        // The first state's lookup is out, and held at its Kitsu.
        gate.asked().await;
        let lookup =
            crate::commands::anilist_banner_fill::banner_for_show(&free, &ids[0], Some(&base));
        // Given as long as the held helpers give a waiter to come, and
        // then let go, so a lookup that waits ends the test rather than
        // hanging it.
        let lookup = tokio::time::timeout(Duration::from_secs(30), lookup)
            .await
            .ok();
        gate.release();
        lookup
    };
    let (first, second) = tokio::join!(first, second);

    let second = second.expect("the second state's lookup waited for the first state's");
    assert_eq!(
        second.expect("the second state's banner"),
        fake.media[0].banner()
    );
    assert_eq!(
        first.expect("the first state's banner"),
        fake.media[0].banner()
    );
}

/// A page's read of a coverless show's detail while a held-back fill's
/// retry is looking up the show's banner runs its own lookup rather than
/// wait for the retry's. The retry's AniList request goes at a retry's
/// rank, which ranks behind every page and background request and is
/// refused where a page's is sent; a page handed that refusal would be served without
/// its banner. The retry's request is answered a minute late, so a page
/// that waits on the retry's lookup is seen to wait, while one that runs
/// its own is answered meanwhile.
#[tokio::test]
async fn a_page_does_not_wait_on_a_banner_lookup_a_retry_leads() {
    let (ids, fake) = strip();
    let kitsu = serve(Kitsu, "GET").await;
    let anilist = serve(crate::held::FirstLate::new(fake.clone()), "POST").await;
    let state = state_with_kitsu_at(&kitsu.uri());
    let copy: AppState = AppState::clone(&state);
    let base = anilist.uri();

    let retry = crate::meta::anilist_gate::as_retry(
        crate::commands::kitsu::kitsu_anime_detail_with_anilist_base(&copy, &ids[0], Some(&base)),
    );
    tokio::pin!(retry);
    let page = async {
        // The retry's banner request is out at AniList.
        let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
        while asked_for_banners(&anilist).await.is_empty() {
            assert!(
                tokio::time::Instant::now() < deadline,
                "the retry never asked AniList"
            );
            tokio::time::sleep(Duration::from_millis(2)).await;
        }
        let read = crate::commands::kitsu::kitsu_anime_detail_with_anilist_base(
            &state,
            &ids[0],
            Some(&base),
        );
        tokio::time::timeout(Duration::from_secs(30), read)
            .await
            .ok()
    };
    let page = tokio::select! {
        detail = &mut retry => panic!("the retry's read was answered first: {detail:?}"),
        page = page => page,
    };

    let page = page.expect("the page's read waited on the banner lookup the retry leads");
    assert_eq!(
        page.expect("the page's detail")
            .cover_image
            .and_then(|c| c.original),
        fake.media[0].banner()
    );
    assert_eq!(asked_for_banners(&anilist).await.len(), 2);
}
