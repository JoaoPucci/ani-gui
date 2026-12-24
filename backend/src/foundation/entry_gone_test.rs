//! A show Kitsu has answered gone, as the catalogue reads it: Kitsu's
//! verdict takes the show page's row of its entry (`kitsu_gone`), and
//! the catalogue's own copy is Kitsu's entry as well, so no reader
//! takes a removed show's status or count from it.

use super::*;

/// Kitsu's answer that `id` is gone, to a read begun now.
fn answered_gone(state: &AppState, id: &str) {
    let begun = crate::history::guard::epoch(&state.history_path);
    let gone = crate::error::AniError::Upstream { status: 404 };
    crate::commands::kitsu_gone::note_failure(state, begun, id, &gone);
    assert!(crate::commands::kitsu_gone::is_gone(state, id).expect("the mark"));
}

/// What a card's check and the batch read of show `id`, asking nobody.
async fn kept(state: &Arc<AppState>, id: &str) -> Show {
    let on = crate::offer::mode::on_in(state).await;
    super::super::placing::kept(state, on, &ask(id))
}

#[tokio::test]
async fn kitsus_gone_answer_takes_the_catalogues_copy_with_the_pages_row() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    kitsu_entry(
        &kitsu,
        "1",
        without_cover(&anime("1", Some(26), "1998-04-03", Some(1), "finished")),
    )
    .await;
    kitsu_mapped(&kitsu, 1, mapped(&[("1", 26, "1998-04-03")])).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 1, &[]);
    read(&s, &ask("1"), &[], &anilist).await;
    assert_eq!(entry_rows(&s), ["foundation:entry:v1:1"]);
    assert_eq!(
        kept(&s, "1").await.query.status.as_deref(),
        Some("finished")
    );

    answered_gone(&s, "1");

    assert_eq!(entry_rows(&s), Vec::<String>::new());
    let show = kept(&s, "1").await;
    assert_eq!(show.query.status, None);
    assert_eq!(show.query.episode_count, None);
}

/// A read Kitsu served before it answered the show gone can land its
/// copy after the verdict took the rows: the mark still stands, and
/// says Kitsu last answered the show gone, so neither the reading a
/// card's check and the batch take nor the catalogue read takes the
/// copy. The catalogue read asks Kitsu, which answers it gone again.
#[tokio::test]
async fn a_copy_beside_kitsus_gone_answer_is_not_read() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    kitsu_entry(
        &kitsu,
        "1",
        without_cover(&anime("1", Some(26), "1998-04-03", Some(1), "finished")),
    )
    .await;
    kitsu_mapped(&kitsu, 1, mapped(&[("1", 26, "1998-04-03")])).await;
    let s = state_switched(&kitsu.uri(), true);
    anilist_records(&s, 1, &[]);
    read(&s, &ask("1"), &[], &anilist).await;
    let key = crate::foundation::entry_copy_key("1");
    let copy = crate::cache::meta_cache_get(&s.cache_pool, &key)
        .expect("the cache")
        .expect("the copy");

    // Kitsu has removed the show since.
    kitsu.reset().await;
    Mock::given(method("GET"))
        .and(path("/anime/1"))
        .respond_with(ResponseTemplate::new(404))
        .mount(&kitsu)
        .await;
    kitsu_mapped(&kitsu, 1, mapped(&[("1", 26, "1998-04-03")])).await;
    answered_gone(&s, "1");
    crate::cache::meta_cache_put(&s.cache_pool, &key, &copy, 3_600).expect("landed late");

    let card = kept(&s, "1").await;
    assert_eq!(card.query.status, None);
    assert_eq!(card.query.episode_count, None);
    let play = read(&s, &ask("1"), &[], &anilist).await;
    assert_eq!(play.query.status, None);
    assert_eq!(play.query.episode_count, None);
}
