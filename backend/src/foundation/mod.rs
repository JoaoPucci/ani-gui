//! What the catalogue knows of a show that every video source asked
//! by tracker number needs, read once and handed to all of them: the
//! show's MyAnimeList number, where its episodes sit on that entry,
//! Kitsu's length and air day for each episode, and how far a source
//! should look for it.
//!
//! It belongs to no source. A source is handed the answer in a
//! [`crate::sources::ShowQuery`] and a [`crate::sources::Ceiling`]
//! and never works either out for itself, so two sources cannot
//! disagree about which episode of which entry a show's episode is.
//!
//! Two parts are written so far, both of them plain functions of
//! what is at hand: [`ceiling`], how far a survey is asked to look,
//! and [`episodes`], Kitsu's facts of a show's episodes from the
//! pages of them the app holds.

pub mod ceiling;
pub mod episodes;
