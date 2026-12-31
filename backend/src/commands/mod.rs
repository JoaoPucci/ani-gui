//! Plain command bodies the HTTP API in [`crate::api`] mounts as routes.
//!
//! Each function returns `Result<T, AniError>` so the API can map errors
//! to HTTP status codes + a JSON body that carries a stable i18n key
//! (see [`crate::i18n::keys`]). No command ever returns a localized
//! string — the frontend owns user-facing copy.

pub mod account;
pub(crate) mod account_absent;
pub mod account_edit;
pub(crate) mod account_epoch;
pub(crate) mod account_failure;
mod account_mapped;
pub(crate) mod account_owner;
pub(crate) mod account_revisions;
pub mod airing;
mod anilist_banner_fill;
pub(crate) mod anilist_banner_memo;
pub mod anilist_eps_thumbs;
pub(crate) mod anilist_ids;
pub mod aniskip;
pub mod app_info;
pub(crate) mod audio_hint;
pub mod availability;
pub(crate) mod availability_flight;
mod availability_mode;
pub mod availability_refresh;
mod availability_reschedule;
mod availability_served_mode;
pub(crate) mod availability_ttl;
mod availability_unread;
pub(crate) mod availability_warm;
pub(crate) mod card_line;
pub mod command_line;
pub mod continue_guess;
pub mod cour;
mod cour_keyword_form;
mod cour_ordinal_form;
mod cour_pairing;
pub mod cour_same_name;
pub mod download;
mod download_audio;
mod download_episode_stem;
mod download_folder_name;
mod download_names;
mod download_place;
pub(crate) mod external_ids;
mod fill_lookups;
pub(crate) mod held_fill;
pub mod listing_picked;
pub mod listing_tags;
pub mod numbering_offset;
pub(crate) mod strip_warm;
pub(crate) mod switch_episode;

#[cfg(test)]
#[path = "appended_extras_flow_test.rs"]
mod appended_extras_flow_test;
mod download_episode_transfer;
#[cfg(test)]
#[path = "download_lock_cleanup_test.rs"]
mod download_lock_cleanup_tests;
#[cfg(test)]
#[path = "download_lock_deadline_test.rs"]
pub(crate) mod download_lock_deadline_test;
#[cfg(test)]
#[path = "download_lock_log_test.rs"]
pub(crate) mod download_lock_log_test;
#[cfg(test)]
#[path = "download_lock_prop_test.rs"]
mod download_lock_prop_tests;
mod download_pacing;
mod download_progress;
mod download_range;
pub(crate) mod download_tool;
mod download_tool_output;
mod download_transfer;
pub mod external_player;
pub mod franchise;
pub mod franchise_art;
pub mod franchise_first_hop;
pub mod franchise_listing;
pub mod franchise_walk;
pub(crate) mod guess_guard;
pub(crate) mod guessed_from;
pub mod history;
pub(crate) mod history_claim;
pub(crate) mod history_forget;
pub(crate) mod history_forget_resolutions;
pub(crate) mod history_forget_skips;
pub(crate) mod history_forget_titles;
pub mod history_link;
pub mod history_number;
mod history_remove;
pub(crate) mod history_resume;
pub(crate) mod history_title_tail;
pub mod kitsu;
pub(crate) mod kitsu_gone;
pub(crate) mod kitsu_played;
pub(crate) mod kitsu_search;
pub mod kitsu_tail;
pub(crate) mod kitsu_title_words;
pub mod kitsu_warm;
pub(crate) mod link_candidates;
pub(crate) mod link_rules;
pub(crate) mod link_verdict;
pub(crate) mod linked_note;
pub mod play;
pub mod play_args;
pub mod play_cache;
pub(crate) mod play_cache_tracks;
pub mod play_external_command;
pub mod play_handoff;
#[cfg(test)]
#[path = "play_handoff_prop_test.rs"]
mod play_handoff_prop_test;
#[cfg(test)]
#[path = "play_handoff_test.rs"]
mod play_handoff_test;
pub mod play_native;
pub mod play_native_appended;
mod play_native_choice;
mod play_native_count_alone;
mod play_native_countless;
mod play_native_dated_name;
mod play_native_dead_listings;
pub mod play_native_episode;
pub mod play_native_format;
mod play_native_genre;
mod play_native_kanji_number;
mod play_native_lookup;
pub(crate) mod play_native_merge;
pub mod play_native_numbering;
pub mod play_native_outcome;
mod play_native_part_title;
pub(crate) mod play_native_record;
pub mod play_native_resolve;
mod play_native_single_video;
mod play_native_span;
mod play_native_split;
#[cfg(test)]
#[path = "play_native_test_provider_test.rs"]
pub(crate) mod play_native_test_provider;
mod play_native_title_grammar;
pub(crate) mod play_native_title_marker;
mod play_native_title_marks;
mod play_native_title_number;
mod play_native_title_reading;
mod play_native_title_verdict;
mod play_native_transient;
mod play_native_version_copies;
mod play_native_version_modes;
mod play_native_version_tag;
pub mod play_native_versions;
pub mod play_native_walk;
mod play_native_wide_listing;
pub mod play_native_year;
pub mod play_resolution_cache;
pub mod play_sources;
pub(crate) mod play_sources_download;
pub(crate) mod play_sources_dub_check;
pub(crate) mod play_sources_guess;
pub mod play_sources_handoff;
mod play_sources_record;
pub mod play_syncplay;
pub mod player_locate;
pub mod progress;
pub mod providers;
pub mod proxy_url;
pub mod session;
pub mod settings;
pub(crate) mod show_settled;
pub mod syncplay;
pub(crate) mod title_match_rows;
pub(crate) mod title_match_store;
pub(crate) mod title_match_year;
pub(crate) mod tracker_map;
pub(crate) mod unsaved_watch;
pub mod watch_order;

pub use app_info::app_info;
pub use external_ids::IdsReads;
pub use external_player::{open_external_player, LaunchArgs};
pub use fill_lookups::FillLookups;
pub use history::{history_clear, history_list};
pub use kitsu::DetailReads;
pub use proxy_url::proxy_base_url;
pub use session::{create_session_with_kind, CreateSessionArgs, CreateSessionResponse};

#[cfg(test)]
#[path = "kitsu_id_compare_test.rs"]
mod kitsu_id_compare_test;

#[cfg(test)]
#[path = "anilist_unanswered_test.rs"]
mod anilist_unanswered_test;

#[cfg(test)]
#[path = "kitsu_adult_hidden_test.rs"]
mod kitsu_adult_hidden_test;

#[cfg(test)]
#[path = "guessed_from_test.rs"]
mod guessed_from_test;

#[cfg(test)]
#[path = "guess_guard_test.rs"]
mod guess_guard_test;

#[cfg(test)]
#[path = "linked_note_test.rs"]
mod linked_note_test;
