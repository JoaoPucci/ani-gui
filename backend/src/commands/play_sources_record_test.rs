//! The neutral row's writers, against the history's guard.

use super::*;

fn state() -> crate::scratch::Scratch<std::sync::Arc<AppState>> {
    crate::offer::testing::state(
        crate::offer::testing::NOWHERE,
        crate::flags::FlagStore::fixed(crate::flags::DECLARED),
    )
}

fn watch() -> Watch {
    Watch {
        show_id: "kitsu:1".into(),
        title: "Show 1".into(),
        ep_no: "2".into(),
    }
}

#[test]
fn a_show_removed_since_the_watch_began_gets_no_row_from_it() {
    let state = state();
    let begun = crate::history::guard::epoch(&state.history_path);
    crate::history::upsert_and_write(
        &state.history_path,
        HistoryEntry {
            ep_no: "1".into(),
            id: "kitsu:1".into(),
            title: "Show 1".into(),
            watched_at: Some(1),
            kitsu_id: Some("1".into()),
            own_number: true,
        },
    )
    .expect("row");
    crate::commands::history_remove::history_delete(&state, "kitsu:1").expect("removed");

    record_watch(&state, &watch(), begun, None, None).expect("recorded");
    write_resolved(
        &state,
        &watch(),
        Asked {
            begun,
            page: Some("1"),
        },
        None,
    );

    assert_eq!(crate::history::read_all(&state.history_path).unwrap(), []);
}

#[test]
fn a_key_that_is_no_kitsu_entrys_is_never_written_here() {
    let state = state();
    let begun = crate::history::guard::epoch(&state.history_path);
    let other = Watch {
        show_id: "show-1-7".into(),
        ..watch()
    };
    record_watch(&state, &other, begun, None, None).expect("recorded");
    assert_eq!(crate::history::read_all(&state.history_path).unwrap(), []);
}

#[test]
fn a_watch_recorded_since_the_play_began_keeps_its_row() {
    // An older play's resolve, or its watch, landing after a newer
    // watch of the show does not move the row back to its episode.
    let state = state();
    let older = crate::history::guard::epoch(&state.history_path);
    let newer = Watch {
        ep_no: "5".into(),
        ..watch()
    };
    record_watch(
        &state,
        &newer,
        crate::history::guard::epoch(&state.history_path),
        None,
        None,
    )
    .expect("recorded");

    write_resolved(
        &state,
        &watch(),
        Asked {
            begun: older,
            page: Some("1"),
        },
        None,
    );
    record_watch(&state, &watch(), older, None, None).expect("recorded");

    let rows = crate::history::read_all(&state.history_path).unwrap();
    assert_eq!(rows.len(), 1, "{rows:?}");
    assert_eq!(rows[0].ep_no, "5");
    assert!(rows[0].watched_at.is_some());
}
