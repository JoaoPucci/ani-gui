//! Property coverage for the mode the switch gives.

use super::*;
use crate::flags::resolve::{resolve, Document};
use crate::flags::DECLARED;
use proptest::prelude::*;

/// Any JSON value a flags file could hold for a flag.
fn any_value() -> impl Strategy<Value = serde_json::Value> {
    prop_oneof![
        any::<bool>().prop_map(serde_json::Value::Bool),
        Just(serde_json::Value::Null),
        any::<i64>().prop_map(|n| serde_json::json!(n)),
        "\\PC{0,8}".prop_map(serde_json::Value::String),
        any::<bool>().prop_map(|b| serde_json::json!([b])),
    ]
}

proptest! {
    /// Whatever a flags file holds, for the switch and for every other
    /// flag, the mode is the video sources exactly when the switch's
    /// value is `true`, and the released path for anything else.
    #[test]
    fn the_mode_is_the_sources_exactly_when_the_switch_is_true(
        switch in proptest::option::of(any_value()),
        others in proptest::collection::btree_map("[a-z_]{1,16}", any_value(), 0..6),
    ) {
        let mut doc: Document = others
            .into_iter()
            .filter(|(name, _)| name != VIDEO_SOURCES.name)
            .collect();
        if let Some(value) = &switch {
            doc.insert(VIDEO_SOURCES.name.to_string(), value.clone());
        }
        let on = switch == Some(serde_json::Value::Bool(true));
        let read = mode(&resolve(DECLARED, Some(&doc)));
        prop_assert_eq!(matches!(read, Mode::Sources(_)), on);
        prop_assert_eq!(read == Mode::Legacy, !on);
    }
}
