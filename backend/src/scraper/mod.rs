//! The native resolver: search a provider, pick the right show, and
//! turn an episode into a playable URL.
//!
//! [`provider`] is the seam: the trait a stream provider implements
//! and the neutral hit and episode types the walks read. [`fetch`] is
//! the impersonating transport and [`gated`] its gate-admitting
//! decorator, and [`dns_failure`] tells a host whose name did not
//! resolve from the transport's other failures; [`hls`] is what every
//! provider's playlists have in common; [`embed_hosts`] reads the
//! video hosts megaplay and zokoanime and walks an episode's
//! servers on them; [`hianime`] is the provider client — the parsers
//! for that site's search, episode listing and server listing over
//! the transport; [`direct`] asks megaplay and zokoanime, each by a
//! client of its own, for an episode by the show's MyAnimeList id,
//! with no list of shows to search. [`gate`] paces
//! the traffic and trips a breaker when the provider starts refusing,
//! [`outcome`] classifies what a request's result says about the
//! provider's health, and [`reservation`] keeps concurrent callers
//! from stampeding it.
//!
//! The commands in [`crate::commands`] compose these into the play,
//! download and availability walks; nothing here decides policy.

pub mod audio_track;
pub mod direct;
pub mod dns_failure;
pub mod embed_hosts;
pub mod fetch;
pub mod gate;
pub mod gated;
pub mod hianime;
pub mod hls;
pub mod outcome;
pub mod play_origin;
pub mod provider;
pub mod redirect;
mod reservation;
mod show_key;
pub mod subtitle_language;
#[cfg(test)]
#[path = "table_provider_test.rs"]
pub(crate) mod table_provider;
pub mod track_preference;
pub(crate) mod unreached;
