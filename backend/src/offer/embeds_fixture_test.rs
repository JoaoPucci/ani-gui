//! Recorded rows for the checks that read what a listing source's rows
//! embed, on the hosts of the sources asked by number as the registry
//! names them, so nothing here names a source. Nothing is asked of a
//! site: the pages are as the listing source listed them.

use crate::foundation::{Ask, Show};
use crate::sources::registry::memory::testing::page_on;
use crate::sources::{Ceiling, Filing, ShowQuery};

/// Pokemon Black and White 2: Introduction Movie's MyAnimeList entry.
pub(crate) const POKEMON_MAL: u32 = 14123;

/// The film's title, as the listing source lists it.
pub(crate) const POKEMON_TITLE: &str = "Pokemon Black and White 2: Introduction Movie";

/// The rows the listing source lists for its one episode, in sub: the
/// first row and its backup, both embedding the second source asked by
/// number's page by number.
pub(crate) fn pokemon_rows() -> [String; 2] {
    [
        page_on(1, "stream/mal/14123/1/sub"),
        page_on(1, "stream/mal/14123/1/sub?s=backup"),
    ]
}

/// A row embedding the first source asked by number's own numbering,
/// as Reze-hen's first row does: a page no answer by number covers.
pub(crate) fn own_numbering() -> String {
    page_on(0, "stream/s-2/145162/sub")
}

/// The listing source's rows for the series' first episode: both on
/// the second source asked by number's page by number.
pub(crate) fn series_first_rows() -> [String; 2] {
    [
        page_on(1, "stream/mal/30/1/sub"),
        page_on(1, "stream/mal/30/1/sub?s=backup"),
    ]
}

/// The film, alone on its entry, with Kitsu's `status`, under the
/// Kitsu id the other checks' tests use.
pub(crate) fn pokemon(status: Option<&str>) -> Show {
    let ask = Ask {
        kitsu_id: "7",
        title: POKEMON_TITLE,
        aliases: &[],
        episode: None,
    };
    Show {
        query: ShowQuery {
            mal_id: Some(POKEMON_MAL),
            filing: Filing::Alone,
            episode_count: Some(1),
            subtype: Some("movie".to_string()),
            status: status.map(str::to_string),
            ..Show::unread(&ask).query
        },
        ceiling: Ceiling::Count(1),
    }
}

/// A series of twelve on entry 30, with Kitsu's `status`.
pub(crate) fn series(status: Option<&str>) -> Show {
    let ask = Ask {
        kitsu_id: "7",
        title: "A Series",
        aliases: &[],
        episode: None,
    };
    Show {
        query: ShowQuery {
            mal_id: Some(30),
            filing: Filing::Alone,
            episode_count: Some(12),
            status: status.map(str::to_string),
            ..Show::unread(&ask).query
        },
        ceiling: Ceiling::Count(12),
    }
}

/// `pages` as the fake source is handed them.
pub(crate) fn named(pages: &[String]) -> Vec<&str> {
    pages.iter().map(String::as_str).collect()
}
