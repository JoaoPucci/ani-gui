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

/// Every key under `prefix`, expired or not, in order.
fn keys_under(state: &AppState, prefix: &str) -> Vec<String> {
    let mut keys: Vec<String> = crate::cache::meta_cache_entries_prefix(&state.cache_pool, prefix)
        .expect("rows")
        .into_iter()
        .map(|(key, _)| key)
        .collect();
    keys.sort();
    keys
}

/// Who is filed on an entry keeps each part's count and dates, and a
/// part's filing is summed from the parts before it: Kitsu's verdict
/// that a part is gone takes both, the removed part's and every
/// filing on an entry it was counted on, as it takes the part's
/// entry. An entry the part was not filed on keeps its rows.
#[tokio::test]
async fn kitsus_gone_answer_takes_the_filings_that_counted_the_show() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    final_chapters(&kitsu).await;
    bebop(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    let site = Site::holding(0, &[1, 2]);
    anilist_records(&s, 51535, &[]);
    read(&s, &ask("46038"), &[&site], &anilist).await;
    anilist_records(&s, 51535, &[]);
    let part2 = read(&s, &ask("47132"), &[&site], &anilist).await;
    assert_eq!(part2.query.filing, Filing::Shared { lead: 1, count: 1 });
    anilist_records(&s, 1, &[]);
    read(&s, &ask("1"), &[], &anilist).await;
    let sharing = crate::cache::families::FOUNDATION_SHARING;
    let filing = crate::cache::families::FOUNDATION_FILING;
    assert_eq!(
        keys_under(&s, &format!("{sharing}m")),
        [format!("{sharing}m1"), format!("{sharing}m51535")]
    );

    answered_gone(&s, "46038");

    assert_eq!(
        keys_under(&s, &format!("{sharing}m")),
        [format!("{sharing}m1")]
    );
    assert_eq!(keys_under(&s, filing), [format!("{filing}1:m1")]);
    assert_eq!(kept(&s, "47132").await.query.filing, Filing::Unread);
}

/// Say the row under `key` was written `seconds` before it was.
fn age(state: &AppState, key: &str, seconds: i64) {
    let conn = state.cache_pool.get().expect("the cache");
    conn.execute(
        "UPDATE meta_cache SET fetched_at = fetched_at - ?1 WHERE key = ?2",
        rusqlite::params![seconds, key],
    )
    .expect("aged");
}

/// The key of Kitsu's answer that `id` is gone.
fn mark(id: &str) -> String {
    format!("{}{id}", crate::commands::kitsu_gone::GONE_PREFIX)
}

/// How many times Kitsu was asked for the mappings to MAL `mal`.
async fn mapping_reads(server: &MockServer, mal: u32) -> usize {
    let asked = server.received_requests().await.unwrap_or_default();
    asked
        .iter()
        .filter(|r| r.url.path() == "/mappings")
        .filter(|r| {
            r.url
                .query_pairs()
                .any(|(k, v)| k == "filter[externalId]" && v == mal.to_string())
        })
        .count()
}

/// A row of who is filed kept before Kitsu answered a part gone, by a
/// build before the verdict deleted such rows, still names the part.
/// A kept row naming a part answered gone after it was written is not
/// read: the next filing on the entry asks who is filed there afresh.
#[tokio::test]
async fn who_is_filed_kept_before_kitsus_gone_answer_is_read_afresh() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    final_chapters(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    let site = Site::holding(0, &[1, 2]);
    anilist_records(&s, 51535, &[]);
    read(&s, &ask("46038"), &[&site], &anilist).await;
    let sharing = format!("{}m51535", crate::cache::families::FOUNDATION_SHARING);
    let listed = crate::cache::meta_cache_get(&s.cache_pool, &sharing)
        .expect("the cache")
        .expect("who is filed");
    assert_eq!(mapping_reads(&kitsu, 51535).await, 1);

    answered_gone(&s, "46038");
    crate::cache::meta_cache_put(&s.cache_pool, &sharing, &listed, 3_600).expect("kept");
    age(&s, &sharing, 60);
    anilist_records(&s, 51535, &[]);
    read(&s, &ask("47132"), &[&site], &anilist).await;

    assert_eq!(
        mapping_reads(&kitsu, 51535).await,
        2,
        "the kept row listed a part Kitsu answered gone since, and was read again"
    );
}

/// A part's filing kept before Kitsu answered another part on its
/// entry gone, and not deleted with it, is summed from the removed
/// part's count. A kept filing read from a part answered gone after it
/// was written is not read.
#[tokio::test]
async fn a_filing_kept_before_kitsus_gone_answer_for_a_part_it_counts_is_not_read() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    final_chapters(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    let site = Site::holding(0, &[1, 2]);
    anilist_records(&s, 51535, &[]);
    let part2 = read(&s, &ask("47132"), &[&site], &anilist).await;
    assert_eq!(part2.query.filing, Filing::Shared { lead: 1, count: 1 });
    let key = filing::key("47132", 51535);
    let summed = crate::cache::meta_cache_get(&s.cache_pool, &key)
        .expect("the cache")
        .expect("the filing");

    answered_gone(&s, "46038");
    crate::cache::meta_cache_put(&s.cache_pool, &key, &summed, 3_600).expect("kept");
    age(&s, &key, 60);

    assert_eq!(kept(&s, "47132").await.query.filing, Filing::Unread);
}

/// A mark Kitsu no longer stands by (an entry it restored, which no
/// viewer has opened since) can stand beside its mappings, which list
/// the part again. Who is filed, read after the mark, and the filing
/// read from it, are kept like any other: the next check asks nothing.
#[tokio::test]
async fn who_is_filed_read_after_kitsus_gone_answer_is_kept() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    final_chapters(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    let site = Site::holding(0, &[1, 2]);
    answered_gone(&s, "46038");
    age(&s, &mark("46038"), 60);

    let mut asked = Vec::new();
    for _ in 0..2 {
        anilist_records(&s, 51535, &[]);
        let part2 = read(&s, &ask("47132"), &[&site], &anilist).await;
        assert_eq!(part2.query.filing, Filing::Shared { lead: 1, count: 1 });
        asked.push((mapping_reads(&kitsu, 51535).await, site.asked().len()));
    }
    assert_eq!(asked[0], asked[1], "the second check asked again");
}

/// A show's own filings go with Kitsu's verdict where no kept row of
/// who is filed names it any more (that row lapses in a day, a filing
/// in thirty), and only its own: a show whose id begins with the same
/// digits keeps its filing.
#[tokio::test]
async fn kitsus_gone_answer_takes_the_shows_own_filings_alone() {
    let kitsu = MockServer::start().await;
    let s = state_switched(&kitsu.uri(), true);
    let alone = serde_json::to_string(&filing::Kept::Alone).expect("row");
    for (id, mal) in [("1", 5), ("1", 6), ("12", 5)] {
        crate::cache::meta_cache_put(&s.cache_pool, &filing::key(id, mal), &alone, 3_600)
            .expect("kept");
    }

    answered_gone(&s, "1");

    let filing = crate::cache::families::FOUNDATION_FILING;
    assert_eq!(keys_under(&s, filing), [format!("{filing}12:m5")]);
}

/// The pages of a show's episodes are Kitsu's entry as well: what a
/// play and a page's check are handed of its episodes, the ceiling
/// read from them, and the lengths the steps read. Kitsu's verdict
/// takes them, and the count of rows Kitsu served on each, and counts
/// that as a change of what the steps read. A show whose id begins
/// with the same digits keeps its own.
#[tokio::test]
async fn kitsus_gone_answer_takes_the_pages_of_the_shows_episodes() {
    let kitsu = MockServer::start().await;
    let s = state_switched(&kitsu.uri(), true);
    for id in ["1", "12"] {
        kept_page(&s, id, 1, &[(1, Some(24), None), (2, Some(24), None)]);
        let served = format!("{}{id}:p1", crate::cache::families::FOUNDATION_EPISODE_PAGE);
        crate::cache::meta_cache_put(&s.cache_pool, &served, "2", 3_600).expect("kept");
    }
    let before = crate::sources::kept_revision::now();

    answered_gone(&s, "1");

    assert!(crate::sources::kept_revision::now() > before);
    let pages = crate::cache::families::KITSU_EPISODES;
    assert_eq!(keys_under(&s, pages), [format!("{pages}12:p1")]);
    let served = crate::cache::families::FOUNDATION_EPISODE_PAGE;
    assert_eq!(keys_under(&s, served), [format!("{served}12:p1")]);
}

/// A page of a show's episodes read while Kitsu answered it gone (the
/// show's page lists them apart from its entry) can land after the
/// verdict. Neither a play nor the steps read a page beside the mark.
#[tokio::test]
async fn a_page_of_episodes_beside_kitsus_gone_answer_is_not_read() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    let s = state_switched(&kitsu.uri(), true);
    answered_gone(&s, "1");
    kept_page(&s, "1", 1, &[(1, Some(24), None), (2, Some(24), None)]);

    let reading = crate::cache::as_of::Reading::now(&s.cache_pool);
    assert_eq!(
        crate::foundation::kept_length_minutes_in(&reading, "1", 1, None),
        None
    );
    let play = read(&s, &ask("1"), &[], &anilist).await;
    assert!(play.query.episodes.is_empty(), "{:?}", play.query.episodes);
}

/// A read of who is filed on an entry, and of a part's filing there,
/// that was under way when Kitsu answered another part gone lands
/// after the verdict, with the removed part listed and counted. It
/// keeps neither row: what it read predates the answer, which a row
/// written after it would not show.
#[tokio::test]
async fn a_filing_read_under_way_at_kitsus_gone_answer_keeps_nothing() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    kitsu_entry(
        &kitsu,
        "46038",
        anime("46038", Some(1), "2023-03-03", Some(51535), "finished"),
    )
    .await;
    kitsu_entry(
        &kitsu,
        "47132",
        anime("47132", Some(1), "2023-11-04", Some(51535), "finished"),
    )
    .await;
    Mock::given(method("GET"))
        .and(path("/mappings"))
        .and(query_param("filter[externalId]", "51535"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_string(mapped(&[
                    ("46038", 1, "2023-03-03"),
                    ("47132", 1, "2023-11-04"),
                ]))
                .set_delay(std::time::Duration::from_millis(1_500)),
        )
        .mount(&kitsu)
        .await;
    let s = state_switched(&kitsu.uri(), true);
    let site = Site::holding(0, &[1, 2]);
    anilist_records(&s, 51535, &[]);

    let asked = ask("47132");
    let witnesses: [&dyn Witness; 1] = [&site];
    let (part2, ()) = tokio::join!(read(&s, &asked, &witnesses, &anilist), async {
        // The verdict lands while Kitsu is still answering the read.
        while mapping_reads(&kitsu, 51535).await == 0 {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        answered_gone(&s, "46038");
    });

    assert_eq!(part2.query.filing, Filing::Shared { lead: 1, count: 1 });
    let sharing = crate::cache::families::FOUNDATION_SHARING;
    assert_eq!(keys_under(&s, &format!("{sharing}m")), Vec::<String>::new());
    assert_eq!(
        keys_under(&s, crate::cache::families::FOUNDATION_FILING),
        Vec::<String>::new()
    );
}

/// While Kitsu's answer that a show is gone stands, the steps read no
/// page of its episodes, and a page can be kept beside it. Taking the
/// answer, by removing the show from history or clearing the history,
/// as a read Kitsu serves does, changes what they read: it is counted.
#[tokio::test]
async fn taking_kitsus_gone_answer_counts_as_a_change_of_what_the_steps_read() {
    for clear in [false, true] {
        let kitsu = MockServer::start().await;
        let s = state_switched(&kitsu.uri(), true);
        answered_gone(&s, "1");
        kept_page(&s, "1", 1, &[(1, Some(24), None)]);
        let before = crate::sources::kept_revision::now();

        if clear {
            crate::commands::history_forget::forget_all(&s).expect("cleared");
        } else {
            crate::commands::kitsu_gone::forget(&s, &["1".to_string()]).expect("removed");
        }

        assert!(!crate::commands::kitsu_gone::is_gone(&s, "1").expect("the mark"));
        assert!(
            crate::sources::kept_revision::now() > before,
            "clear: {clear}"
        );
    }
}

/// Refuse every delete of a row under `prefix`.
fn refuse_deletes(state: &AppState, prefix: &str) {
    let refuse = format!(
        "CREATE TRIGGER refused BEFORE DELETE ON meta_cache \
         WHEN old.key LIKE '{prefix}%' BEGIN SELECT RAISE(ABORT, 'refused'); END;"
    );
    state
        .cache_pool
        .get()
        .expect("the cache")
        .execute_batch(&refuse)
        .expect("refused");
}

/// Kitsu's verdict that cannot take a filing that counts the show, or
/// a page of its episodes, stores no mark, and leaves the id standing:
/// the state before the mark existed, rather than a mark beside rows
/// it says are gone.
#[tokio::test]
async fn a_verdict_that_cannot_take_the_shows_rows_leaves_it_standing() {
    for family in [
        crate::cache::families::FOUNDATION_FILING,
        crate::cache::families::KITSU_EPISODES,
    ] {
        let kitsu = MockServer::start().await;
        let s = state_switched(&kitsu.uri(), true);
        let alone = serde_json::to_string(&filing::Kept::Alone).expect("row");
        crate::cache::meta_cache_put(&s.cache_pool, &filing::key("1", 5), &alone, 3_600)
            .expect("kept");
        kept_page(&s, "1", 1, &[(1, Some(24), None)]);
        refuse_deletes(&s, family);

        let begun = crate::history::guard::epoch(&s.history_path);
        let gone = crate::error::AniError::Upstream { status: 404 };
        crate::commands::kitsu_gone::note_failure(&s, begun, "1", &gone);

        assert!(
            !crate::commands::kitsu_gone::is_gone(&s, "1").expect("the mark"),
            "{family}"
        );
    }
}

/// Say the row under `key` was written in the second Kitsu's answer
/// that `id` is gone was.
fn stamp_as_mark(state: &AppState, key: &str, id: &str) {
    let conn = state.cache_pool.get().expect("the cache");
    conn.execute(
        "UPDATE meta_cache SET fetched_at = \
         (SELECT fetched_at FROM meta_cache WHERE key = ?2) WHERE key = ?1",
        rusqlite::params![key, mark(id)],
    )
    .expect("stamped");
}

/// A row a read keeps is written after the second its read began, and
/// one written in the second of Kitsu's answer that a part it names is
/// gone was begun at or before the answer, which the write refuses to
/// keep. A row stamped with the answer's second was written while the
/// answer landed, and is not read: neither who is filed nor a filing.
#[tokio::test]
async fn a_row_written_in_the_second_of_kitsus_gone_answer_is_not_read() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    final_chapters(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    let site = Site::holding(0, &[1, 2]);
    anilist_records(&s, 51535, &[]);
    read(&s, &ask("47132"), &[&site], &anilist).await;
    let sharing = format!("{}m51535", crate::cache::families::FOUNDATION_SHARING);
    let filed = filing::key("47132", 51535);
    let rows: Vec<(String, String)> = [&sharing, &filed]
        .into_iter()
        .map(|key| {
            let body = crate::cache::meta_cache_get(&s.cache_pool, key)
                .expect("the cache")
                .expect("kept");
            (key.clone(), body)
        })
        .collect();

    answered_gone(&s, "46038");
    for (key, body) in &rows {
        crate::cache::meta_cache_put(&s.cache_pool, key, body, 3_600).expect("kept");
        stamp_as_mark(&s, key, "46038");
    }

    assert_eq!(kept(&s, "47132").await.query.filing, Filing::Unread);
    crate::cache::meta_cache_delete(&s.cache_pool, &filed).expect("deleted");
    let asked = mapping_reads(&kitsu, 51535).await;
    anilist_records(&s, 51535, &[]);
    read(&s, &ask("47132"), &[&site], &anilist).await;
    assert_eq!(
        mapping_reads(&kitsu, 51535).await,
        asked + 1,
        "who is filed was read"
    );
}

/// Kitsu's answer that a part is gone can be stored between a read's
/// look for it and the read's write of who is filed. The read looks
/// again once its row is written, and takes the row back.
#[tokio::test]
async fn a_row_written_as_kitsus_gone_answer_lands_is_taken_back() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    final_chapters(&kitsu).await;
    let s = state_switched(&kitsu.uri(), true);
    let sharing = format!("{}m51535", crate::cache::families::FOUNDATION_SHARING);
    // The answer lands with the row.
    let lands = format!(
        "CREATE TRIGGER lands AFTER INSERT ON meta_cache WHEN new.key = '{sharing}' \
         BEGIN INSERT OR REPLACE INTO meta_cache(key, body, fetched_at, ttl_seconds) \
         VALUES ('{}', '1', new.fetched_at, 31536000); END;",
        mark("46038")
    );
    s.cache_pool
        .get()
        .expect("the cache")
        .execute_batch(&lands)
        .expect("the trigger");
    anilist_records(&s, 51535, &[]);
    read(&s, &ask("47132"), &[&Site::holding(0, &[1, 2])], &anilist).await;

    assert!(crate::commands::kitsu_gone::is_gone(&s, "46038").expect("the mark"));
    assert_eq!(
        crate::cache::meta_cache_get(&s.cache_pool, &sharing).expect("the cache"),
        None
    );
}

/// A filing nothing explains names no part, but it can come of one: a
/// part with no episode count leaves the entry unexplained. Read while
/// Kitsu answered that part gone, it is used but not kept either.
#[tokio::test]
async fn an_unexplained_filing_read_under_way_at_kitsus_gone_answer_keeps_nothing() {
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    kitsu_entry(
        &kitsu,
        "46038",
        anime("46038", None, "2023-03-03", Some(51535), "finished"),
    )
    .await;
    kitsu_entry(
        &kitsu,
        "47132",
        anime("47132", Some(1), "2023-11-04", Some(51535), "finished"),
    )
    .await;
    Mock::given(method("GET"))
        .and(path("/mappings"))
        .and(query_param("filter[externalId]", "51535"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_string(mapped(&[
                    ("46038", 0, "2023-03-03"),
                    ("47132", 1, "2023-11-04"),
                ]))
                .set_delay(std::time::Duration::from_millis(1_500)),
        )
        .mount(&kitsu)
        .await;
    let s = state_switched(&kitsu.uri(), true);
    let site = Site::holding(0, &[1, 2]);
    anilist_records(&s, 51535, &[]);
    let asked = ask("47132");
    let witnesses: [&dyn Witness; 1] = [&site];

    let (part2, ()) = tokio::join!(read(&s, &asked, &witnesses, &anilist), async {
        while mapping_reads(&kitsu, 51535).await == 0 {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        answered_gone(&s, "46038");
    });

    assert_eq!(part2.query.filing, Filing::Unexplained);
    assert_eq!(
        keys_under(&s, crate::cache::families::FOUNDATION_FILING),
        Vec::<String>::new()
    );
}

/// Removing a show from history deletes its marks, a mark past its
/// lifetime included, which no reader counts but nothing else deletes.
#[tokio::test]
async fn removing_a_show_from_history_deletes_its_lapsed_mark() {
    let kitsu = MockServer::start().await;
    let s = state_switched(&kitsu.uri(), true);
    answered_gone(&s, "1");
    age(&s, &mark("1"), 2 * 365 * 24 * 60 * 60);
    assert!(!crate::commands::kitsu_gone::is_gone(&s, "1").expect("the mark"));

    crate::commands::kitsu_gone::forget(&s, &["1".to_string()]).expect("removed");

    let row = crate::cache::meta_cache_row(&s.cache_pool, &mark("1")).expect("the cache");
    assert!(row.is_none(), "{row:?}");
}

/// Kitsu's verdict deletes the show's rows, then stores its mark. A
/// filing written between the two, and looked over again before the
/// mark is there, sees no answer, and one nothing explains names no
/// part for a reader to judge. The verdict takes the show's filings
/// again once its mark is stored.
#[tokio::test]
async fn a_filing_written_while_kitsus_gone_answer_is_stored_goes_with_it() {
    let kitsu = MockServer::start().await;
    let s = state_switched(&kitsu.uri(), true);
    let sharing = format!("{}m51535", crate::cache::families::FOUNDATION_SHARING);
    let listed = r#"{"owners":[{"id":"46038","episodes":null,"start":null,"end":null},{"id":"47132","episodes":1,"start":null,"end":null}],"complete":true}"#;
    kept_page(&s, "46038", 1, &[(1, Some(24), None)]);
    let filed = filing::key("47132", 51535);
    let unexplained = serde_json::to_string(&filing::Kept::Unexplained).expect("row");
    // The verdict's last delete, the pages, lets the read write.
    let writes = format!(
        "CREATE TRIGGER writes AFTER DELETE ON meta_cache \
         WHEN old.key LIKE '{}46038:p%' \
         BEGIN INSERT OR REPLACE INTO meta_cache(key, body, fetched_at, ttl_seconds) \
         VALUES ('{sharing}', '{listed}', CAST(strftime('%s','now') AS INTEGER), 86400), \
         ('{filed}', '{unexplained}', CAST(strftime('%s','now') AS INTEGER), 86400); END;",
        crate::cache::families::KITSU_EPISODES
    );
    s.cache_pool
        .get()
        .expect("the cache")
        .execute_batch(&writes)
        .expect("the trigger");

    answered_gone(&s, "46038");

    for key in [&sharing, &filed] {
        let row = crate::cache::meta_cache_row(&s.cache_pool, key).expect("the cache");
        assert!(row.is_none(), "{key}: {row:?}");
    }
}

/// The likelier shape of the same window: who is filed was kept before
/// the verdict, which deletes it with every listed part's filing, and
/// a read that had it in hand writes a filing nothing explains between
/// the deletes and the mark. No kept row names the part by then; the
/// verdict takes again the filings it took.
#[tokio::test]
async fn a_filing_written_while_kitsus_gone_answer_is_stored_goes_with_it_once_its_list_is_gone() {
    let kitsu = MockServer::start().await;
    let s = state_switched(&kitsu.uri(), true);
    let sharing = format!("{}m51535", crate::cache::families::FOUNDATION_SHARING);
    let listed = r#"{"owners":[{"id":"46038","episodes":null,"start":null,"end":null},{"id":"47132","episodes":1,"start":null,"end":null}],"complete":true}"#;
    crate::cache::meta_cache_put(&s.cache_pool, &sharing, listed, 86_400).expect("kept");
    kept_page(&s, "46038", 1, &[(1, Some(24), None)]);
    let filed = filing::key("47132", 51535);
    let unexplained = serde_json::to_string(&filing::Kept::Unexplained).expect("row");
    let writes = format!(
        "CREATE TRIGGER writes AFTER DELETE ON meta_cache \
         WHEN old.key LIKE '{}46038:p%' \
         BEGIN INSERT OR REPLACE INTO meta_cache(key, body, fetched_at, ttl_seconds) \
         VALUES ('{filed}', '{unexplained}', CAST(strftime('%s','now') AS INTEGER), 86400); END;",
        crate::cache::families::KITSU_EPISODES
    );
    s.cache_pool
        .get()
        .expect("the cache")
        .execute_batch(&writes)
        .expect("the trigger");

    answered_gone(&s, "46038");

    let row = crate::cache::meta_cache_row(&s.cache_pool, &filed).expect("the cache");
    assert!(row.is_none(), "{row:?}");
}
