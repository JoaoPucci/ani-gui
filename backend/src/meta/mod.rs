//! Metadata client for Kitsu and AniList.
//!
//! Kitsu is the primary source for show metadata, search and episodes.
//! AniList supplies the Trending Now order, airing status and schedule,
//! the banner and per-episode thumbnail backfills where Kitsu has none,
//! the id bridging between the two, and the signed-in account's profile
//! and list. See `docs/architecture.md` §discovery.

pub mod anilist;
pub mod anilist_airing;
pub(crate) mod anilist_batch;
pub(crate) mod anilist_gate;
pub mod anilist_media;
pub(crate) mod anilist_pages;
pub(crate) mod anilist_recording;
pub(crate) mod anilist_refusal;
pub mod anilist_streaming_eps;
#[cfg(test)]
pub(crate) mod anilist_streaming_eps_fake_test;
pub mod anilist_user;
pub mod aniskip;
pub mod github;
pub mod images;
pub(crate) mod inflight;
pub mod kitsu;
pub mod kitsu_page;
pub mod mal_user;
mod mal_user_net;
mod mal_user_parse;
pub(crate) mod present;
pub(crate) mod rate_limit;

#[cfg(test)]
#[path = "shape_test.rs"]
mod shape_tests;

#[cfg(test)]
#[path = "shape_prop_test.rs"]
pub(crate) mod shape_prop_tests;
