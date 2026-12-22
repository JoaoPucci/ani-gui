//! Recorded rows for the checks that read what hianime's rows embed.
//! Nothing here is asked of a site: the pages are as hianime listed
//! them.

use crate::foundation::{Ask, Show};
use crate::sources::{Ceiling, Filing, ShowQuery};

/// Pokemon Black and White 2: Introduction Movie's MyAnimeList entry.
pub(crate) const POKEMON_MAL: u32 = 14123;

/// The rows hianime lists for its one episode, in sub: HD-1 and its
/// backup, both embedding zokoanime's page by number.
pub(crate) const POKEMON_ROWS: [&str; 2] = [
    "https://zokoanime.video/stream/mal/14123/1/sub",
    "https://zokoanime.video/stream/mal/14123/1/sub?s=backup",
];

/// A row embedding megaplay's own numbering, as Reze-hen's HD-1 does:
/// a page no answer by number covers.
pub(crate) const OWN_NUMBERING: &str = "https://megaplay.buzz/stream/s-2/145162/sub";

/// The film, alone on its entry, with Kitsu's `status`, under the
/// Kitsu id the other checks' tests use.
pub(crate) fn pokemon(status: Option<&str>) -> Show {
    let ask = Ask {
        kitsu_id: "7",
        title: "Pokemon Black and White 2: Introduction Movie",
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

/// hianime's rows for the series' first episode: both on zokoanime's
/// page by number.
pub(crate) const SERIES_FIRST_ROWS: [&str; 2] = [
    "https://zokoanime.video/stream/mal/30/1/sub",
    "https://zokoanime.video/stream/mal/30/1/sub?s=backup",
];
