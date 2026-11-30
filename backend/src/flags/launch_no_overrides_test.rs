//! A build without the `flag-overrides` feature — a release — reads no
//! saved override, even one sitting beside its config file in a test run
//! that asks for them: the flags settle as they did before overrides
//! existed.

use super::{plan_from_env, start, TEST_FLAGS_ENV, UNATTENDED_ENV};
use crate::config::paths::{TEST_ENV_LOCK, TEST_PROFILE_ROOT_ENV};
use crate::flags::store::{FlagStore, Origin};
use crate::flags::{FlagValue, DECLARED};

/// The name the feature's test-run switch has in a build that has it.
const OPT_IN_ENV: &str = "ANI_GUI_TEST_FLAG_OVERRIDES";

#[test]
fn a_saved_override_beside_the_config_changes_nothing() {
    let _guard = TEST_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let td = tempfile::tempdir().expect("tempdir");
    let config = td.path().join("config");
    std::fs::create_dir_all(&config).expect("mkdir");
    let all_on: serde_json::Map<String, serde_json::Value> = DECLARED
        .iter()
        .map(|d| (d.name.to_string(), serde_json::Value::Bool(true)))
        .collect();
    let file = serde_json::json!({ "overrides": all_on }).to_string();
    std::fs::write(config.join("flag-overrides.json"), file).expect("write");

    let vars = [
        UNATTENDED_ENV,
        OPT_IN_ENV,
        TEST_PROFILE_ROOT_ENV,
        TEST_FLAGS_ENV,
    ];
    let saved: Vec<_> = vars.iter().map(std::env::var_os).collect();
    std::env::set_var(UNATTENDED_ENV, "1");
    std::env::set_var(OPT_IN_ENV, "1");
    std::env::set_var(TEST_PROFILE_ROOT_ENV, td.path());
    std::env::remove_var(TEST_FLAGS_ENV);

    let store = FlagStore::pending(DECLARED);
    let runtime = tokio::runtime::Runtime::new().expect("runtime");
    runtime
        .block_on(async {
            let plan = plan_from_env(None);
            start(store.clone(), reqwest::Client::new(), plan).await
        })
        .expect("join");

    for (v, old) in vars.iter().zip(saved) {
        match old {
            Some(value) => std::env::set_var(v, value),
            None => std::env::remove_var(v),
        }
    }
    assert_eq!(store.origin(), Origin::Test);
    for decl in DECLARED {
        assert_eq!(
            store.current().get(decl.name),
            Some(FlagValue::Bool(false)),
            "{}",
            decl.name
        );
        assert_eq!(store.origin_of(decl), Origin::Test, "{}", decl.name);
    }
}
