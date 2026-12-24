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
