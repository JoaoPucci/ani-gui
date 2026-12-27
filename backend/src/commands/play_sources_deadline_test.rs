//! A play's minute counts from the moment it was asked for, through
//! the catalogue's read and every source, and through the play of a
//! later episode Continue opens in its place: one minute for the whole
//! play ([`crate::offer::run::DEADLINE`]).

use std::sync::Arc;

use super::*;
use crate::api::play_routes::tests::{kitsu, seated, Holding};
use crate::error::AniError;
use crate::offer::run::DEADLINE;

fn play_args(episode: &str) -> PlayArgs {
    serde_json::from_value(serde_json::json!({
        "title": "Show 1",
        "episode": episode,
        "mode": "sub",
        "kitsu_id": "1",
    }))
    .expect("play args")
}

#[tokio::test]
async fn a_play_asked_for_a_minute_ago_ends_not_now_and_asks_no_site() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let state: &Arc<AppState> = &seated.state;
    let on = crate::offer::mode::on_in(state).await;
    let begun = Begun {
        asked: crate::history::guard::Asked::now(&state.history_path, Some("1")),
        guess: None,
        settle: None,
        began: tokio::time::Instant::now()
            .checked_sub(DEADLINE)
            .expect("a clock that has run a minute"),
    };
    let played = played_since(state, on, &play_args("1"), None, begun, &mut |_| {}).await;
    assert!(
        matches!(played, Err(AniError::NotPlayableNow)),
        "{:?}",
        played.map(|covered| covered.session.session_id)
    );
    for site in &seated.sites {
        assert_eq!(site.asked(), Vec::new());
    }
}
