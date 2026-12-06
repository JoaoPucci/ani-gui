//! zokoanime's descriptor: what it is asked at, how, and what it
//! brings and is trusted for.

use crate::scraper::direct::ZOKOANIME_BASE;
use crate::sources::{Addressing, Brings, SourceId};

#[test]
fn zokoanime_declares_itself_under_its_own_id_and_name() {
    let descriptor = SourceId::Zokoanime.descriptor();
    assert_eq!(descriptor.id, SourceId::Zokoanime);
    assert_eq!(descriptor.name, "zokoanime");
}

#[test]
fn zokoanime_is_asked_at_the_site_its_client_reads() {
    let sites = SourceId::Zokoanime.descriptor().sites;
    assert_eq!(sites, ["zokoanime.video"]);
    assert_eq!(format!("https://{}", sites[0]), ZOKOANIME_BASE);
}

#[test]
fn zokoanime_is_asked_by_tracker_number_and_brings_what_a_number_reaches() {
    let descriptor = SourceId::Zokoanime.descriptor();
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
fn both_checks_run_on_zokoanimes_files() {
    let trusts = &SourceId::Zokoanime.descriptor().trusts;
    assert!(!trusts.dub_same_as_sub.is_trusted());
    assert!(!trusts.length.is_trusted());
}
