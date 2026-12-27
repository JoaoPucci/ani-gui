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

fn show(source: SourceId, entry: u32) -> Lacking {
    Lacking {
        source,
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
    let lacking = [show(SourceId::Zokoanime, POKEMON)];
    assert!(stands_on_lack(&pokemon_rows(), Audio::Sub, &lacking));
}

#[test]
fn rows_on_both_sites_stand_on_a_lack_when_both_lack_the_show() {
    let rows = vec![
        megaplay("stream/mal/14123/1/sub"),
        zokoanime("stream/mal/14123/1/sub"),
    ];
    let both = [
        show(SourceId::Megaplay, POKEMON),
        show(SourceId::Zokoanime, POKEMON),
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
        show(SourceId::Megaplay, POKEMON),
        show(SourceId::Zokoanime, POKEMON),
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
    let lacking = [show(SourceId::Zokoanime, POKEMON)];
    assert!(!stands_on_lack(&[], Audio::Sub, &lacking));
}

#[test]
fn a_site_not_heard_lacking_the_show_leaves_the_yes() {
    let lacking = [show(SourceId::Megaplay, POKEMON)];
    assert!(!stands_on_lack(&pokemon_rows(), Audio::Sub, &lacking));
    assert!(!stands_on_lack(&pokemon_rows(), Audio::Sub, &[]));
}

#[test]
fn a_page_of_another_entry_leaves_the_yes() {
    let lacking = [show(SourceId::Zokoanime, POKEMON + 1)];
    assert!(!stands_on_lack(&pokemon_rows(), Audio::Sub, &lacking));
}

#[test]
fn a_page_in_the_other_audio_leaves_the_yes() {
    let lacking = [show(SourceId::Zokoanime, POKEMON)];
    assert!(!stands_on_lack(&pokemon_rows(), Audio::Dub, &lacking));
    let dubbed = [zokoanime("stream/mal/14123/1/dub")];
    assert!(stands_on_lack(&dubbed, Audio::Dub, &lacking));
}

#[test]
fn a_page_by_number_on_a_host_no_site_here_reads_leaves_the_yes() {
    let elsewhere = ["https://mirror.invalid/stream/mal/14123/1/sub".to_string()];
    let lacking = [
        show(SourceId::Megaplay, POKEMON),
        show(SourceId::Zokoanime, POKEMON),
    ];
    assert!(!stands_on_lack(&elsewhere, Audio::Sub, &lacking));
}

#[test]
fn a_page_with_more_or_fewer_parts_than_one_by_number_leaves_the_yes() {
    let lacking = [show(SourceId::Zokoanime, POKEMON)];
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
        source: SourceId::Zokoanime,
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

// A play that found a file lacking the viewer's subtitle language asks
// hianime's rows for one with it, and passes over a row whose page is
// a copy the play already had, or knows lacks it: the page by number
// of a site asked by number it names, for the episode it asked.

#[test]
fn the_page_by_number_of_a_site_named_for_the_episode_is_passed_over() {
    let page = megaplay("stream/mal/99/1/sub");
    assert!(passed_over(
        &page,
        Audio::Sub,
        (99, 1),
        &[SourceId::Megaplay]
    ));
    let page = zokoanime("stream/mal/99/1/sub");
    assert!(passed_over(
        &page,
        Audio::Sub,
        (99, 1),
        &[SourceId::Megaplay, SourceId::Zokoanime]
    ));
}

#[test]
fn a_backup_server_of_a_page_by_number_is_tried() {
    // Another server of the site, which may carry other subtitles: the
    // site asked by number asked the page itself.
    let backup = zokoanime("stream/mal/99/1/sub?s=backup");
    assert!(!passed_over(
        &backup,
        Audio::Sub,
        (99, 1),
        &[SourceId::Megaplay, SourceId::Zokoanime]
    ));
}

#[test]
fn a_page_of_a_site_not_named_another_episode_or_audio_or_another_form_is_tried() {
    let named = [SourceId::Megaplay];
    // The same page on the other site, which the play has not had.
    assert!(!passed_over(
        &zokoanime("stream/mal/99/1/sub"),
        Audio::Sub,
        (99, 1),
        &named
    ));
    // Another episode, another entry, the other audio.
    assert!(!passed_over(
        &megaplay("stream/mal/99/2/sub"),
        Audio::Sub,
        (99, 1),
        &named
    ));
    assert!(!passed_over(
        &megaplay("stream/mal/98/1/sub"),
        Audio::Sub,
        (99, 1),
        &named
    ));
    assert!(!passed_over(
        &megaplay("stream/mal/99/1/dub"),
        Audio::Sub,
        (99, 1),
        &named
    ));
    // A site's own numbering: another copy, which may carry other
    // subtitles.
    assert!(!passed_over(
        &megaplay("stream/s-2/5001/sub"),
        Audio::Sub,
        (99, 1),
        &named
    ));
    // Nothing named.
    assert!(!passed_over(
        &megaplay("stream/mal/99/1/sub"),
        Audio::Sub,
        (99, 1),
        &[]
    ));
}
