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
//! [`ceiling`] is the one part written so far: how far a survey is
//! asked to look.

pub mod ceiling;
