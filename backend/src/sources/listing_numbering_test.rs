//! A resolve through the source puts right what the released resolve
//! puts right: a stamp an earlier version wrote by a row's former tag,
//! read against the listing the resolve paid for.

use std::sync::Arc;

use super::*;
use crate::commands::numbering_offset::{display_stamp, put_display};
use crate::commands::play_native_test_provider::{stitched_recap, STITCHED, STITCHED_SLUG};
use crate::offer::mode::decided;
use crate::offer::testing::{state_providing, NOWHERE};
use crate::provider_set::ProviderSet;
use crate::scraper::provider::{Provider, ShowKey};
use crate::sources::{registry, Addressing, Filing};

fn show() -> ShowQuery {
    ShowQuery {
        kitsu_id: "7".to_string(),
        title: STITCHED.to_string(),
        aliases: Vec::new(),
        mal_id: None,
        episode_count: Some(12),
        year: Some(2026),
        subtype: Some("ONA".to_string()),
        status: None,
        filing: Filing::Unread,
        episodes: Vec::new(),
    }
}

fn episode(number: &str) -> EpisodeAsk {
    EpisodeAsk {
        episode: number.to_string(),
        audio: Audio::Sub,
        quality: "best".to_string(),
        version: None,
        captions: crate::sources::Captions::default(),
        budget: crate::sources::Budget::default(),
    }
}

#[tokio::test]
async fn a_resolve_puts_right_a_stamp_an_earlier_version_wrote_by_a_former_tag() {
    // A history row from before stamped the stitched recap's slot 2
    // "2.5". Any episode's resolve pays for the listing, where slot 2
    // is "1.5": the stamp is put right, as the released play, prefetch
    // and download put it right, for a viewer's play and a prepared one.
    for class in [RequestClass::ViewerPlay, RequestClass::Preparing] {
        let table = Arc::new(stitched_recap());
        let state = state_providing(
            NOWHERE,
            decided(true),
            ProviderSet::for_tests().with_stub(Arc::clone(&table)),
        );
        let key = ShowKey::new(Provider::id(table.as_ref()), STITCHED_SLUG).to_string();
        put_display(&state, &key, 0, 2, "2.5");
        let descriptor = registry::descriptors()
            .find(|d| d.addressing == Addressing::ByOwnListing)
            .expect("a source with a list of its own");
        let source = ListingSource::new(Arc::clone(&state), descriptor, ProviderSet::TEST_DEFAULT);
        let cx = Cx {
            class,
            site: SiteAccess::Open,
        };
        source
            .resolve(&cx, &show(), &episode("5"))
            .await
            .expect("served");
        assert_eq!(
            display_stamp(&state, &key),
            Some((2, "1.5".to_string())),
            "{class:?}"
        );
    }
}

#[tokio::test]
async fn a_show_removed_from_history_while_its_resolve_is_out_is_not_stamped() {
    // The removal takes the show's numbering with its row. A resolve
    // still out when it lands writes none of it back: the row the
    // resolve's own key names, or a row naming the entry played under
    // another key, as the released play's guard reads it.
    removed_while_out(None).await;
    removed_while_out(Some("7")).await;
}

/// A row from before, removed while the resolve waits on the site:
/// the row under the resolve's own key when `entry` is none, else a
/// row under another key naming the Kitsu entry `entry`.
async fn removed_while_out(entry: Option<&str>) {
    let (hold, gate) = crate::held::gate();
    let table = Arc::new(stitched_recap().holding(hold));
    let state = state_providing(
        NOWHERE,
        decided(true),
        ProviderSet::for_tests().with_stub(Arc::clone(&table)),
    );
    let key = ShowKey::new(Provider::id(table.as_ref()), STITCHED_SLUG).to_string();
    let row = entry.map_or_else(|| key.clone(), |_| "elsewhere:other-show".to_string());
    crate::history::upsert_and_write(
        &state.history_path,
        crate::history::HistoryEntry {
            ep_no: "2".into(),
            id: row.clone(),
            title: STITCHED.into(),
            watched_at: None,
            kitsu_id: entry.map(str::to_string),
            own_number: false,
        },
    )
    .expect("a row from before");
    put_display(&state, &key, 0, 2, "2.5");
    let descriptor = registry::descriptors()
        .find(|d| d.addressing == Addressing::ByOwnListing)
        .expect("a source with a list of its own");
    let source = ListingSource::new(Arc::clone(&state), descriptor, ProviderSet::TEST_DEFAULT);
    let cx = Cx {
        class: RequestClass::ViewerPlay,
        site: SiteAccess::Open,
    };
    let show = show();
    let ask = episode("5");
    let resolving = source.resolve(&cx, &show, &ask);
    tokio::pin!(resolving);
    tokio::select! {
        () = gate.asked() => {}
        ended = &mut resolving => panic!("the resolve ended without asking the site: {:?}", ended.is_ok()),
    }
    assert!(crate::commands::history::history_delete(&state, &row).expect("removed"));
    let removed = (
        display_stamp(&state, &key),
        crate::commands::numbering_offset::has(&state, &key),
    );
    gate.release();
    resolving.await.expect("served");
    assert_eq!(
        (
            display_stamp(&state, &key),
            crate::commands::numbering_offset::has(&state, &key),
        ),
        removed,
        "{entry:?}"
    );
}
