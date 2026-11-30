//! Whatever the overrides file holds, only declared flags get one, and
//! the overlay changes exactly the flags it names.

use proptest::prelude::*;
use serde_json::{Map, Value};

use super::{apply, parse, serialize, with_set, Overrides};
use crate::flags::decl::FlagValue;
use crate::flags::resolve::{resolve, Document};
use crate::flags::test_decls::{A, B, TEST_DECLS};

fn name() -> impl Strategy<Value = String> {
    prop_oneof![
        Just(A.to_string()),
        Just(B.to_string()),
        "[a-z_]{0,10}",
        any::<String>(),
    ]
}

fn value() -> impl Strategy<Value = Value> {
    prop_oneof![
        any::<bool>().prop_map(Value::Bool),
        Just(Value::Null),
        any::<i64>().prop_map(Value::from),
        prop_oneof![Just("true".to_string()), any::<String>()].prop_map(Value::String),
    ]
}

fn file() -> impl Strategy<Value = Vec<u8>> {
    prop::collection::vec((name(), value()), 0..6).prop_map(|kv| {
        let inner: Map<String, Value> = kv.into_iter().collect();
        serde_json::to_vec(&serde_json::json!({ "overrides": inner })).expect("json")
    })
}

fn saved() -> impl Strategy<Value = Overrides> {
    (
        prop::option::of(any::<bool>()),
        prop::option::of(any::<bool>()),
    )
        .prop_map(|(a, b)| {
            let mut s = Overrides::new();
            if let Some(v) = a {
                s.insert(A, v);
            }
            if let Some(v) = b {
                s.insert(B, v);
            }
            s
        })
}

fn doc() -> impl Strategy<Value = Option<Document>> {
    prop::option::of((any::<bool>(), any::<bool>()).prop_map(|(a, b)| {
        let mut d = Document::new();
        d.insert(A.to_string(), Value::Bool(a));
        d.insert(B.to_string(), Value::Bool(b));
        d
    }))
}

proptest! {
    #[test]
    fn parsing_keeps_only_a_declared_flags_bool(bytes in file()) {
        let got = parse(TEST_DECLS, &bytes);
        let raw: Value = serde_json::from_slice(&bytes).expect("json");
        for (name, v) in &got {
            prop_assert!(TEST_DECLS.iter().any(|d| d.name == *name));
            prop_assert_eq!(raw["overrides"][*name].as_bool(), Some(*v));
        }
        for d in TEST_DECLS {
            let present = raw["overrides"][d.name].as_bool();
            prop_assert_eq!(got.get(d.name).copied(), present);
        }
    }

    #[test]
    fn a_saved_set_reads_back_as_itself(s in saved()) {
        prop_assert_eq!(parse(TEST_DECLS, &serialize(&s)), s);
    }

    #[test]
    fn the_overlay_changes_exactly_the_flags_it_names(d in doc(), s in saved()) {
        let base = resolve(TEST_DECLS, d.as_ref());
        let got = apply(&base, TEST_DECLS, &s);
        for decl in TEST_DECLS {
            let want = match s.get(decl.name) {
                Some(v) => Some(FlagValue::Bool(*v)),
                None => base.get(decl.name),
            };
            prop_assert_eq!(got.get(decl.name), want);
        }
    }

    #[test]
    fn setting_then_reading_names_the_value_set(s in saved(), v in prop::option::of(any::<bool>()), pick_a in any::<bool>()) {
        let flag = if pick_a { A } else { B };
        let next = with_set(TEST_DECLS, &s, flag, v).expect("declared");
        prop_assert_eq!(next.get(flag).copied(), v);
        let other = if pick_a { B } else { A };
        prop_assert_eq!(next.get(other), s.get(other));
    }
}
