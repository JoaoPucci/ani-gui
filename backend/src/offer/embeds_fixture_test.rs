//! Recorded rows for the checks that read what hianime's rows embed.
//! Nothing here is asked of a site: the pages are as hianime listed
//! them.

use std::sync::Arc;

use crate::foundation::{Ask, Show};
use crate::scraper::embed_hosts::servers::ServerEmbed;
use crate::scraper::provider::{BrowseHit, EpisodeRef, ProviderId};
use crate::scraper::table_provider::{Answer, TableProvider};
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
            title: POKEMON_TITLE.to_string(),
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

/// The film's title, as hianime lists it.
pub(crate) const POKEMON_TITLE: &str = "Pokemon Black and White 2: Introduction Movie";

/// Its listing's key on hianime.
pub(crate) const POKEMON_SLUG: &str = "pokemon-black-and-white-2-introduction-movie-701";

/// hianime's id of its one episode.
pub(crate) const POKEMON_EPISODE_ID: u64 = 7011;

/// A dub row hianime lists beside the sub rows: never read for sub.
pub(crate) const POKEMON_DUBBED: &str = "https://zokoanime.video/stream/mal/14123/1/dub";

fn server(mode: &str, name: &str, url: &str) -> ServerEmbed {
    ServerEmbed {
        mode: mode.to_string(),
        name: name.to_string(),
        embed_url: url.to_string(),
    }
}

/// hianime's listing of the film: one episode.
pub(crate) fn pokemon_listing() -> Vec<EpisodeRef> {
    vec![EpisodeRef {
        id: POKEMON_EPISODE_ID,
        number: 1,
        number2: None,
        former_tag: None,
        title: None,
    }]
}

/// hianime listing the film once; its episode answers `mode` to the
/// mode question, and lists its rows (HD-1, a dub row, and the
/// backup) when `with_rows`.
pub(crate) fn pokemon_site(mode: Answer<bool>, with_rows: bool) -> Arc<TableProvider> {
    let table = TableProvider::new()
        .answering_as(ProviderId::Hianime)
        .hits(
            POKEMON_TITLE,
            vec![BrowseHit {
                slug: POKEMON_SLUG.to_string(),
                title: POKEMON_TITLE.to_string(),
                kind: None,
                jname: None,
            }],
        )
        .listing(701, pokemon_listing())
        .mode(POKEMON_EPISODE_ID, "sub", mode);
    Arc::new(if with_rows {
        table.rows(
            POKEMON_EPISODE_ID,
            vec![
                server("sub", "HD-1", POKEMON_ROWS[0]),
                server("dub", "HD-1", POKEMON_DUBBED),
                server("sub", "HD-2", POKEMON_ROWS[1]),
            ],
        )
    } else {
        table
    })
}
