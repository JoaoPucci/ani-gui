//! megaplay's descriptor: what it is asked at, how, and what it
//! brings and is trusted for.

use crate::scraper::direct::MEGAPLAY_BASE;
use crate::sources::{Addressing, Brings, SourceId};

#[test]
fn megaplay_declares_itself_under_its_own_id_and_name() {
    let descriptor = SourceId::Megaplay.descriptor();
    assert_eq!(descriptor.id, SourceId::Megaplay);
    assert_eq!(descriptor.name, "megaplay");
}

#[test]
fn megaplay_is_asked_at_the_site_its_client_reads() {
    let sites = SourceId::Megaplay.descriptor().sites;
    assert_eq!(sites, ["megaplay.buzz"]);
    assert_eq!(format!("https://{}", sites[0]), MEGAPLAY_BASE);
}

#[test]
fn megaplay_is_asked_by_tracker_number_and_brings_what_a_number_reaches() {
    let descriptor = SourceId::Megaplay.descriptor();
    assert_eq!(descriptor.addressing, Addressing::ByTrackerNumber);
    assert_eq!(
        descriptor.brings,
        Brings {
            episodes: true,
            dub: true,
            extras: false,
            versions: false,
            unmapped_shows: false,
            subtitles: true,
            guess_settle: false,
        }
    );
}

#[test]
fn megaplays_dub_is_trusted_and_its_length_checked() {
    let trusts = &SourceId::Megaplay.descriptor().trusts;
    assert!(trusts.dub_same_as_sub.is_trusted());
    assert!(!trusts.length.is_trusted());
}
