//! A source that cannot be asked now still has what it can play from
//! what it remembers offered; one that can be asked is read as it
//! says, and nothing it remembers is added.

use std::sync::Arc;

use async_trait::async_trait;

use super::tests::{page, show};
use super::*;
use crate::offer::merge::Standing;
use crate::offer::testing::{state_switched, NOWHERE};
use crate::sources::{
    registry, Addressing, Cx, Descriptor, EpisodeAsk, KeptPlayable, Served, ShowQuery, Source,
    SourceError, Survey, Version,
};

/// A source with a list of its own whose site says nothing, and which
/// remembers it can play a recap and a second copy.
struct Remembering;

fn remembered() -> KeptPlayable {
    KeptPlayable {
        extras: vec!["12.5".to_string()],
        versions: vec![
            Version {
                label: "standard".to_string(),
                key: "list:a-1".to_string(),
                in_audio: Some(true),
            },
            Version {
                label: "uncensored".to_string(),
                key: "list:a-uncensored-2".to_string(),
                in_audio: None,
            },
        ],
    }
}

#[async_trait]
impl Source for Remembering {
    fn descriptor(&self) -> &'static Descriptor {
        registry::descriptors()
            .find(|d| d.addressing == Addressing::ByOwnListing)
            .expect("a source has a list of its own")
    }

    fn kept_playable(&self, _: &ShowQuery, _: Audio) -> KeptPlayable {
        remembered()
    }

    async fn carries(&self, _: &Cx, _: &ShowQuery, _: Audio) -> Result<bool, SourceError> {
        Err(SourceError::Inconclusive)
    }

    async fn survey(
        &self,
        _: &Cx,
        _: &ShowQuery,
        _: Audio,
        _: Ceiling,
    ) -> Result<Survey, SourceError> {
        Err(SourceError::Inconclusive)
    }

    async fn resolve(&self, _: &Cx, _: &ShowQuery, _: &EpisodeAsk) -> Result<Served, SourceError> {
        Err(SourceError::Inconclusive)
    }
}

fn seated(standing: Standing) -> Seated {
    Seated {
        source: Arc::new(Remembering) as Arc<dyn Source>,
        standing,
    }
}

#[tokio::test]
async fn a_down_source_still_offers_what_it_can_play_from_memory() {
    let state = state_switched(NOWHERE, true);
    let offer = answer(
        &state,
        &page(),
        &show(Ceiling::Count(12)),
        &[seated(Standing::Unusable)],
    )
    .await;
    assert!(offer.available);
    assert_eq!(offer.extra_episodes, ["12.5"]);
    let keys: Vec<&str> = offer.versions.iter().map(|v| v.show_key.as_str()).collect();
    assert_eq!(keys, ["list:a-1", "list:a-uncensored-2"]);
}

#[tokio::test]
async fn a_source_that_can_be_asked_is_read_as_it_says() {
    let state = state_switched(NOWHERE, true);
    let offer = answer(
        &state,
        &page(),
        &show(Ceiling::Count(12)),
        &[seated(Standing::Usable)],
    )
    .await;
    assert!(!offer.available);
    assert!(offer.extra_episodes.is_empty());
    assert!(offer.versions.is_empty());
}
