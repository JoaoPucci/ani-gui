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
