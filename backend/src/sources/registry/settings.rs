//! What the Settings list says of each source that tells one from
//! another: the line saying what it brings, and whose servers its own
//! list points at. It sits with the registry, which is where a source
//! is named. The line travels as a key the page resolves in the
//! viewer's language, never as text (AGENTS §4).

use super::SourceId;

/// The line the Settings list writes under a source's name: a message
/// key, and the source the line speaks of, whose name fills it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Line {
    /// The message key, as the page's messages name it.
    pub key: &'static str,
    /// The source the line speaks of, by name, when it speaks of one.
    pub about: Option<SourceId>,
}

/// What `id` brings, as the Settings list says it.
#[must_use]
pub const fn line(id: SourceId) -> Line {
    match id {
        SourceId::Megaplay => Line {
            key: "settings_sources_line_most",
            about: None,
        },
        SourceId::Zokoanime => Line {
            key: "settings_sources_line_same",
            about: Some(SourceId::Megaplay),
        },
        SourceId::Hianime => Line {
            key: "settings_sources_line_listing",
            about: None,
        },
    }
}

/// The sources whose video servers `id`'s own list of shows points
/// at: video it can play from their servers whatever their switches
/// say (decision 3).
#[must_use]
pub const fn servers_listed(id: SourceId) -> &'static [SourceId] {
    match id {
        // Its rows are megaplay's and zokoanime's own addresses
        // (`docs/sources.md`, "hianime's memory").
        SourceId::Hianime => &[SourceId::Megaplay, SourceId::Zokoanime],
        SourceId::Megaplay | SourceId::Zokoanime => &[],
    }
}

#[cfg(test)]
#[path = "settings_test.rs"]
mod tests;
