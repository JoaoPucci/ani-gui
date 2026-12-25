//! hianime's descriptor: what it is asked at, how, and what it brings
//! and is trusted for.

use crate::scraper::hianime::HIANIME_BASE;
use crate::sources::{Addressing, Brings, SourceId};

#[test]
fn hianime_declares_itself_under_its_own_id_and_name() {
    let descriptor = SourceId::Hianime.descriptor();
    assert_eq!(descriptor.id, SourceId::Hianime);
    assert_eq!(descriptor.name, "hianime");
}

#[test]
fn hianime_is_asked_at_the_site_its_client_reads() {
    let sites = SourceId::Hianime.descriptor().sites;
    assert_eq!(sites, ["hianime.fm"]);
    assert_eq!(format!("https://{}", sites[0]), HIANIME_BASE);
}

#[test]
fn hianime_is_asked_through_its_own_list_and_brings_what_a_list_carries() {
    let descriptor = SourceId::Hianime.descriptor();
    assert_eq!(descriptor.addressing, Addressing::ByOwnListing);
    assert_eq!(
        descriptor.brings,
        Brings {
            episodes: true,
            dub: true,
            extras: true,
            versions: true,
            unmapped_shows: true,
            subtitles: true,
            guess_settle: true,
        }
    );
}

#[test]
fn both_checks_run_on_what_hianimes_list_points_at() {
    let trusts = &SourceId::Hianime.descriptor().trusts;
    assert!(!trusts.dub_same_as_sub.is_trusted());
    assert!(!trusts.length.is_trusted());
}
