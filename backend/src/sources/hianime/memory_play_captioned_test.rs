//! A play wanting a subtitle language the file it found lacks asks
//! hianime for it: hianime's rows for the episode, kept or asked of its
//! site once, are tried in their order, a row the play passes over left
//! out, and the first whose file has the language plays. Rows the
//! memory cannot find leave hianime unable to say.

use super::*;
use crate::scraper::table_provider::Answer as Table;
use crate::sources::Captioned;

/// The first site asked by number's own copy of episode 1, in a form
/// that names no MyAnimeList number.
fn english() -> String {
    page_on(0, "stream/s-2/6001/sub")
}

/// The second site's own copy of episode 1.
fn portuguese() -> String {
    page_on(1, "stream/s-2/6002/sub")
}

/// Episode 1 of the standard copy listed with `rows`.
async fn listed_with(state: &Arc<AppState>, rows: Vec<ServerEmbed>) {
    taught_with(state, &twelve(100), vec![(101, rows)], false).await;
}

/// A play of episode 1 in subtitles by a viewer whose app runs in
/// Brazilian Portuguese.
fn wanting() -> EpisodeAsk {
    EpisodeAsk {
        captions: Captions {
            remembered: None,
            locale: "pt-BR".to_string(),
        },
        ..ask("1", None)
    }
}

async fn captioned(stood: &Stood, cx: &Cx, passed: &crate::sources::Passed) -> Captioned {
    registry::source(SourceId::Hianime, &stood.state)
        .expect("hianime")
        .captioned(cx, &show(), &wanting(), passed)
        .await
}

fn served(answer: Captioned) -> crate::sources::Served {
    match answer {
        Captioned::Served(served) => served,
        other => panic!("expected a file, got {other:?}"),
    }
}

#[tokio::test]
async fn the_first_row_with_the_language_plays_and_a_row_passed_over_is_not_asked() {
    let stood = stood(
        Addresses::default()
            .says(&numbered_1(), Says::PlaysIn(&["pt-BR"]))
            .says(&english(), Says::PlaysIn(&["en"]))
            .says(&portuguese(), Says::PlaysIn(&["en", "pt-BR"])),
    );
    listed_with(
        &stood.state,
        vec![
            server(&numbered_1()),
            server(&english()),
            server(&portuguese()),
        ],
    )
    .await;
    let numbered = numbered_1();
    let served = served(captioned(&stood, &OPEN, &move |page| page == numbered).await);
    assert_eq!(served.stream.url, master_of(&portuguese()));
    assert_eq!(served.subtitle_languages(), vec!["en", "pt-BR"]);
    let listed = served.listed.expect("the row hianime listed");
    assert_eq!(listed.title, "A Show");
    assert_eq!(listed.episode, "1");
    // The row passed over is never asked; the one without the language
    // is asked and passed by.
    assert_eq!(stood.sites.asked(), [english(), portuguese()]);
    assert!(
        stood.hianime.asked().is_empty(),
        "{:?}",
        stood.hianime.asked()
    );
}

#[tokio::test]
async fn the_file_served_is_measured_by_the_site_of_its_row() {
    let stood = stood(Addresses::default().says(&portuguese(), Says::PlaysIn(&["pt-BR"])));
    listed_with(&stood.state, vec![server(&portuguese())]).await;
    // One source, as a play's seat holds it: the one that served the
    // file is the one asked to measure it.
    let hianime = registry::source(SourceId::Hianime, &stood.state).expect("hianime");
    let served = served(
        hianime
            .captioned(&OPEN, &show(), &wanting(), &|_| false)
            .await,
    );
    assert_eq!(hianime.measure(&OPEN, &served).await, Some(LENGTH));
    assert_eq!(
        stood.sites.asked(),
        [
            portuguese(),
            format!("length of {}", master_of(&portuguese()))
        ]
    );
}

#[tokio::test]
async fn with_no_row_holding_the_language_none_has_it() {
    let stood = stood(
        Addresses::default()
            .says(&english(), Says::PlaysIn(&["en"]))
            .says(&portuguese(), Says::Fails),
    );
    listed_with(
        &stood.state,
        vec![server(&english()), server(&portuguese())],
    )
    .await;
    assert_eq!(
        captioned(&stood, &OPEN, &|_| false).await,
        Captioned::NoneHas
    );
    assert_eq!(stood.sites.asked(), [english(), portuguese()]);
}

#[tokio::test]
async fn with_every_row_passed_over_none_has_it_and_nothing_is_asked() {
    let stood = stood(Addresses::default().says(&numbered_1(), Says::PlaysIn(&["pt-BR"])));
    listed_with(&stood.state, vec![server(&numbered_1())]).await;
    assert_eq!(
        captioned(&stood, &OPEN, &|_| true).await,
        Captioned::NoneHas
    );
    assert!(stood.sites.asked().is_empty());
}

#[tokio::test]
async fn with_no_listing_kept_hianime_cannot_say() {
    let stood = stood(Addresses::default().says(&portuguese(), Says::PlaysIn(&["pt-BR"])));
    assert_eq!(
        captioned(&stood, &OPEN, &|_| false).await,
        Captioned::Unknown
    );
    assert!(stood.sites.asked().is_empty());
    assert!(stood.hianime.asked().is_empty());
}

#[tokio::test]
async fn rows_not_kept_are_asked_of_hianimes_site_once() {
    let table = TableProvider::new()
        .mode(101, "sub", Table::Ok(true))
        .rows(101, vec![server(&english()), server(&portuguese())]);
    let stood = stood_with(
        Addresses::default()
            .says(&english(), Says::PlaysIn(&["en"]))
            .says(&portuguese(), Says::PlaysIn(&["pt-BR"])),
        None,
        table,
    );
    listed_with(&stood.state, Vec::new()).await;
    let served = served(captioned(&stood, &OPEN, &|_| false).await);
    assert_eq!(served.stream.url, master_of(&portuguese()));
    assert_eq!(
        stood.hianime.asked().len(),
        1,
        "{:?}",
        stood.hianime.asked()
    );
}

#[tokio::test]
async fn rows_not_kept_with_hianime_closed_leave_it_unable_to_say() {
    let table = TableProvider::new()
        .mode(101, "sub", Table::Ok(true))
        .rows(101, vec![server(&portuguese())]);
    let stood = stood_with(
        Addresses::default().says(&portuguese(), Says::PlaysIn(&["pt-BR"])),
        None,
        table,
    );
    listed_with(&stood.state, Vec::new()).await;
    assert_eq!(
        captioned(&stood, &CLOSED, &|_| false).await,
        Captioned::Unknown
    );
    assert!(stood.hianime.asked().is_empty());
    assert!(stood.sites.asked().is_empty());
}

#[tokio::test]
async fn rows_kept_play_with_hianime_closed() {
    let stood = stood(Addresses::default().says(&portuguese(), Says::PlaysIn(&["pt-BR"])));
    listed_with(&stood.state, vec![server(&portuguese())]).await;
    let served = served(captioned(&stood, &CLOSED, &|_| false).await);
    assert_eq!(served.stream.url, master_of(&portuguese()));
}

#[tokio::test]
async fn with_the_video_sources_switched_off_hianime_cannot_say() {
    let sites = Arc::new(Addresses::default().says(&portuguese(), Says::PlaysIn(&["pt-BR"])));
    let hianime = Arc::new(TableProvider::new().answering_as(ProviderId::Hianime));
    let set = ProviderSet::listing(vec![ProviderId::Hianime]).with_stub(Arc::clone(&hianime));
    let state = state_providing(
        NOWHERE,
        decided(false),
        standing_in(set, &(Arc::clone(&sites) as Arc<dyn Pages>)),
    );
    let stood = Stood {
        state,
        hianime,
        sites,
    };
    // What a read with the switch on kept, before it went off.
    let crate::offer::Mode::Sources(on) = crate::offer::mode::mode(&decided(true).current()) else {
        panic!("the switch is on");
    };
    let standard = twelve(100);
    memory::learn(
        &stood.state.cache_pool,
        on,
        KITSU,
        &Picked {
            provider: ProviderId::Hianime,
            copies: vec![CopyRead {
                kind: Some(VersionKind::Standard),
                key: STANDARD.to_string(),
                title: "A Show",
                episodes: &standard,
                unread_past: None,
            }],
            unread_past: None,
            rows: vec![(101, vec![server(&portuguese())])],
        },
        None,
    );
    assert_eq!(
        captioned(&stood, &OPEN, &|_| false).await,
        Captioned::Unknown
    );
    assert!(stood.sites.asked().is_empty());
}

#[tokio::test]
async fn rows_that_held_none_with_the_language_are_not_tried_again() {
    let stood = stood(Addresses::default().says(&english(), Says::PlaysIn(&["en"])));
    listed_with(&stood.state, vec![server(&english())]).await;
    let hianime = registry::source(SourceId::Hianime, &stood.state).expect("hianime");
    for _ in 0..2 {
        let answer = hianime
            .captioned(&OPEN, &show(), &wanting(), &|_| false)
            .await;
        assert_eq!(answer, Captioned::NoneHas);
    }
    assert_eq!(stood.sites.asked(), [english()]);
}

#[tokio::test]
async fn a_rows_ask_spent_without_rows_leaves_none_with_the_language() {
    // The site was asked for the rows and read none: hianime's one ask
    // is spent, and the play does not ask it again the ordinary way.
    let table = TableProvider::new().mode(101, "sub", Table::Ok(true));
    let stood = stood_with(Addresses::default(), None, table);
    listed_with(&stood.state, Vec::new()).await;
    assert_eq!(
        captioned(&stood, &OPEN, &|_| false).await,
        Captioned::NoneHas
    );
    assert_eq!(
        stood.hianime.asked().len(),
        1,
        "{:?}",
        stood.hianime.asked()
    );
}

#[tokio::test(start_paused = true)]
async fn the_ask_ends_within_its_budget_the_rows_ask_included() {
    // The rows take eight seconds to read and the page five more to
    // play: the ask has ten in all, counted from its start, so the walk
    // never has to cut it.
    let table = TableProvider::new()
        .mode(101, "sub", Table::Ok(true))
        .rows(101, vec![server(&portuguese())])
        .delaying(std::time::Duration::from_secs(8));
    let stood = stood_with(
        Addresses::default().says(
            &portuguese(),
            Says::PlaysAfter(std::time::Duration::from_secs(5)),
        ),
        None,
        table,
    );
    listed_with(&stood.state, Vec::new()).await;
    let ask = EpisodeAsk {
        budget: Budget {
            first_answer: None,
            total: std::time::Duration::from_secs(10),
        },
        ..wanting()
    };
    let begun = tokio::time::Instant::now();
    let hianime = registry::source(SourceId::Hianime, &stood.state).expect("hianime");
    let _ = hianime.captioned(&OPEN, &show(), &ask, &|_| false).await;
    assert!(
        begun.elapsed() <= std::time::Duration::from_secs(10),
        "{:?}",
        begun.elapsed()
    );
}

#[tokio::test]
async fn rows_that_all_answered_gone_are_asked_for_again() {
    // The rows kept all answered gone: they say nothing of the language.
    // They are forgotten, and the next play asks the site for the rows.
    let table = TableProvider::new()
        .mode(101, "sub", Table::Ok(true))
        .rows(101, vec![server(&portuguese())]);
    let stood = stood_with(
        Addresses::default()
            .says(&english(), Says::Gone)
            .says(&portuguese(), Says::PlaysIn(&["pt-BR"])),
        None,
        table,
    );
    listed_with(&stood.state, vec![server(&english())]).await;
    assert_eq!(
        captioned(&stood, &OPEN, &|_| false).await,
        Captioned::NoneHas
    );
    let served = served(captioned(&stood, &OPEN, &|_| false).await);
    assert_eq!(served.stream.url, master_of(&portuguese()));
}

#[tokio::test]
async fn rows_one_of_which_failed_are_tried_again() {
    // One row lacked the language and the other failed: that one says
    // nothing of the language, and the next play tries the rows again.
    let stood = stood(
        Addresses::default()
            .says(&english(), Says::PlaysIn(&["en"]))
            .says(&portuguese(), Says::Fails),
    );
    listed_with(
        &stood.state,
        vec![server(&english()), server(&portuguese())],
    )
    .await;
    for _ in 0..2 {
        assert_eq!(
            captioned(&stood, &OPEN, &|_| false).await,
            Captioned::NoneHas
        );
    }
    assert_eq!(
        stood.sites.asked(),
        [english(), portuguese(), english(), portuguese()]
    );
}

#[tokio::test]
async fn a_listing_kept_with_no_episode_ids_leaves_hianime_unable_to_say() {
    // A listing an earlier version kept names no episode ids: nothing
    // can be asked for the rows, nothing is, and hianime is left to the
    // ordinary ask.
    let table = TableProvider::new()
        .mode(101, "sub", Table::Ok(true))
        .rows(101, vec![server(&portuguese())]);
    let stood = stood_with(
        Addresses::default().says(&portuguese(), Says::PlaysIn(&["pt-BR"])),
        None,
        table,
    );
    listed_with(&stood.state, Vec::new()).await;
    let mut kept = memory::listing(&stood.state.cache_pool, KITSU).expect("kept");
    for copy in &mut kept.copies {
        copy.ids.clear();
    }
    let key = format!(
        "{}{}:{KITSU}",
        crate::cache::families::SOURCE_MEMORY,
        SourceId::Hianime.label()
    );
    let body = serde_json::to_string(&kept).expect("json");
    crate::cache::meta_cache_put(&stood.state.cache_pool, &key, &body, u64::MAX).expect("kept");
    assert_eq!(
        captioned(&stood, &OPEN, &|_| false).await,
        Captioned::Unknown
    );
    assert!(stood.hianime.asked().is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_rows_ask_slower_than_the_budget_is_cut_at_it() {
    // The rows take eight seconds to read, the ask has five: it ends at
    // five, not when the site answers.
    let table = TableProvider::new()
        .mode(101, "sub", Table::Ok(true))
        .rows(101, vec![server(&portuguese())])
        .delaying(std::time::Duration::from_secs(8));
    let stood = stood_with(
        Addresses::default().says(&portuguese(), Says::PlaysIn(&["pt-BR"])),
        None,
        table,
    );
    listed_with(&stood.state, Vec::new()).await;
    let ask = EpisodeAsk {
        budget: Budget {
            first_answer: None,
            total: std::time::Duration::from_secs(5),
        },
        ..wanting()
    };
    let begun = tokio::time::Instant::now();
    let hianime = registry::source(SourceId::Hianime, &stood.state).expect("hianime");
    let _ = hianime.captioned(&OPEN, &show(), &ask, &|_| false).await;
    assert!(
        begun.elapsed() <= std::time::Duration::from_secs(5),
        "{:?}",
        begun.elapsed()
    );
}

#[tokio::test]
async fn rows_tried_while_the_show_left_the_history_are_not_kept_without_the_language() {
    // The show's history row is removed while its rows are being
    // tried: the removal takes what hianime remembers of the show, and
    // the rows tried are not written back as holding no file with the
    // language.
    let stood = stood(Addresses::default().says(&english(), Says::PlaysIn(&["en"])));
    listed_with(&stood.state, vec![server(&english())]).await;
    crate::history::upsert_and_write(
        &stood.state.history_path,
        crate::history::HistoryEntry {
            ep_no: "1".into(),
            id: STANDARD.into(),
            title: "A Show".into(),
            watched_at: None,
            kitsu_id: Some(KITSU.to_string()),
            own_number: false,
        },
    )
    .expect("a row from before");
    *stood.sites.removing.lock().expect("hook") =
        Some((Arc::downgrade(&stood.state), STANDARD.to_string()));
    assert_eq!(
        captioned(&stood, &OPEN, &|_| false).await,
        Captioned::NoneHas
    );
    assert_eq!(stood.sites.asked(), [english()]);
    let kept = format!(
        "{}hianime:{KITSU}|{STANDARD}|1|sub||pt-BR",
        crate::cache::families::SOURCE_CAPTIONS_NONE
    );
    assert_eq!(
        crate::cache::meta_cache_get(&stood.state.cache_pool, &kept).expect("read"),
        None
    );
}

#[tokio::test]
async fn rows_without_the_language_with_one_passed_over_are_tried_again() {
    // One play passed the Portuguese row over and found the English one
    // without the language: that says nothing of the row it passed
    // over, and a play passing nothing over plays it.
    let stood = stood(
        Addresses::default()
            .says(&portuguese(), Says::PlaysIn(&["pt-BR"]))
            .says(&english(), Says::PlaysIn(&["en"])),
    );
    listed_with(
        &stood.state,
        vec![server(&portuguese()), server(&english())],
    )
    .await;
    let skipping = portuguese();
    let passed = move |page: &str| page == skipping;
    assert_eq!(captioned(&stood, &OPEN, &passed).await, Captioned::NoneHas);
    let served = served(captioned(&stood, &OPEN, &|_| false).await);
    assert_eq!(served.stream.url, master_of(&portuguese()));
}

#[tokio::test]
async fn rows_kept_without_the_language_are_tried_again_once_hianime_lists_others() {
    // The rows kept held none with the language; hianime's next read of
    // the episode lists another row, which has it, and the next play
    // plays it.
    let stood = stood(
        Addresses::default()
            .says(&english(), Says::PlaysIn(&["en"]))
            .says(&portuguese(), Says::PlaysIn(&["pt-BR"])),
    );
    listed_with(&stood.state, vec![server(&english())]).await;
    assert_eq!(
        captioned(&stood, &OPEN, &|_| false).await,
        Captioned::NoneHas
    );
    listed_with(
        &stood.state,
        vec![server(&english()), server(&portuguese())],
    )
    .await;
    let served = served(captioned(&stood, &OPEN, &|_| false).await);
    assert_eq!(served.stream.url, master_of(&portuguese()));
}
