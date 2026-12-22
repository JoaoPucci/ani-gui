//! A yes stands on the sites asked by number only where every page a
//! source's rows name is one of theirs, by number, that the site said
//! it lacks.

use super::*;

const POKEMON: u32 = 14123;

fn zokoanime(path: &str) -> String {
    format!("https://zokoanime.video/{path}")
}

fn megaplay(path: &str) -> String {
    format!("https://megaplay.buzz/{path}")
}

fn show(site: DirectSite, entry: u32) -> Lacking {
    Lacking {
        site,
        entry,
        episode: None,
    }
}

/// Pokemon Black and White 2: Introduction Movie, as hianime lists it:
/// both rows of its one episode embed zokoanime's page by number.
fn pokemon_rows() -> Vec<String> {
    vec![
        zokoanime("stream/mal/14123/1/sub"),
        zokoanime("stream/mal/14123/1/sub?s=backup"),
    ]
}

#[test]
fn every_row_on_a_site_that_lacks_the_show_stands_on_its_lack() {
    let lacking = [show(DirectSite::Zokoanime, POKEMON)];
    assert!(stands_on_lack(&pokemon_rows(), Audio::Sub, &lacking));
}

#[test]
fn rows_on_both_sites_stand_on_a_lack_when_both_lack_the_show() {
    let rows = vec![
        megaplay("stream/mal/14123/1/sub"),
        zokoanime("stream/mal/14123/1/sub"),
    ];
    let both = [
        show(DirectSite::Megaplay, POKEMON),
        show(DirectSite::Zokoanime, POKEMON),
    ];
    assert!(stands_on_lack(&rows, Audio::Sub, &both));
    assert!(!stands_on_lack(&rows, Audio::Sub, &both[1..]));
}

/// Reze-hen: hianime's HD-1 row embeds megaplay's own numbering, not
/// its page by number, so nothing megaplay said by number covers it.
#[test]
fn a_row_in_another_form_leaves_the_yes() {
    let mut rows = pokemon_rows();
    rows.push(megaplay("stream/s-2/145162/sub"));
    let lacking = [
        show(DirectSite::Megaplay, POKEMON),
        show(DirectSite::Zokoanime, POKEMON),
    ];
    assert!(!stands_on_lack(&rows, Audio::Sub, &lacking));
    assert!(!stands_on_lack(
        &[megaplay("stream/s-2/145162/sub")],
        Audio::Sub,
        &lacking
    ));
}

#[test]
fn no_rows_stand_on_nothing() {
    let lacking = [show(DirectSite::Zokoanime, POKEMON)];
    assert!(!stands_on_lack(&[], Audio::Sub, &lacking));
}

#[test]
fn a_site_not_heard_lacking_the_show_leaves_the_yes() {
    let lacking = [show(DirectSite::Megaplay, POKEMON)];
    assert!(!stands_on_lack(&pokemon_rows(), Audio::Sub, &lacking));
    assert!(!stands_on_lack(&pokemon_rows(), Audio::Sub, &[]));
}

#[test]
fn a_page_of_another_entry_leaves_the_yes() {
    let lacking = [show(DirectSite::Zokoanime, POKEMON + 1)];
    assert!(!stands_on_lack(&pokemon_rows(), Audio::Sub, &lacking));
}

#[test]
fn a_page_in_the_other_audio_leaves_the_yes() {
    let lacking = [show(DirectSite::Zokoanime, POKEMON)];
    assert!(!stands_on_lack(&pokemon_rows(), Audio::Dub, &lacking));
    let dubbed = [zokoanime("stream/mal/14123/1/dub")];
    assert!(stands_on_lack(&dubbed, Audio::Dub, &lacking));
}

#[test]
fn a_page_by_number_on_a_host_no_site_here_reads_leaves_the_yes() {
    let elsewhere = ["https://mirror.invalid/stream/mal/14123/1/sub".to_string()];
    let lacking = [
        show(DirectSite::Megaplay, POKEMON),
        show(DirectSite::Zokoanime, POKEMON),
    ];
    assert!(!stands_on_lack(&elsewhere, Audio::Sub, &lacking));
}

#[test]
fn a_page_with_more_or_fewer_parts_than_one_by_number_leaves_the_yes() {
    let lacking = [show(DirectSite::Zokoanime, POKEMON)];
    for path in [
        "stream/mal/14123/1",
        "stream/mal/14123/1/sub/extra",
        "stream/mal/x/1/sub",
        "stream/mal/14123/one/sub",
        "embed/mal/14123/1/sub",
    ] {
        assert!(
            !stands_on_lack(&[zokoanime(path)], Audio::Sub, &lacking),
            "{path}"
        );
    }
}

/// A site that lacks one episode of a show it carries covers that
/// episode's page and no other.
#[test]
fn a_site_that_lacks_one_episode_covers_that_episode_alone() {
    let lacking = [Lacking {
        site: DirectSite::Zokoanime,
        entry: 30,
        episode: Some(13),
    }];
    let thirteen = [
        zokoanime("stream/mal/30/13/sub"),
        zokoanime("stream/mal/30/13/sub?s=backup"),
    ];
    assert!(stands_on_lack(&thirteen, Audio::Sub, &lacking));
    assert!(!stands_on_lack(
        &[zokoanime("stream/mal/30/12/sub")],
        Audio::Sub,
        &lacking
    ));
}
