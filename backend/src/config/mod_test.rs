//! Tests for `crate::config`. Extracted via `#[path]` so the inline
//! `#[cfg(test)]` module's complexity doesn't pile onto `mod.rs`'s CCN
//! budget — per `project_crap_inline_test_gotcha`.

use super::*;

#[test]
fn defaults_match_ani_cli_defaults() {
    let c = Config::default();
    assert_eq!(c.mode, "sub");
    assert_eq!(c.external_player, "mpv");
}

/// The setting downloads read, as a written config names it.
fn written(c: &Config) -> String {
    toml::to_string_pretty(c).expect("serialize")
}

#[test]
fn download_quality_defaults_to_best() {
    // Downloads take the master's best unless the user picks a height.
    assert!(
        written(&Config::default()).contains("download_quality = \"best\""),
        "{}",
        written(&Config::default())
    );
}

#[test]
fn a_written_config_carries_no_quality_setting() {
    // The player always starts on Auto and every hand-off gets the
    // master, so the one quality left is the download's, under its
    // own name.
    let body = written(&Config::default());
    assert!(!body.lines().any(|l| l.starts_with("quality ")), "{body}");
}

#[test]
fn an_old_quality_comes_up_as_download_quality_best() {
    // Everyone starts again at Best: a height picked to save bandwidth
    // while streaming says nothing about a file, which never buffers.
    // The old key is dropped on the next write.
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("config.toml");
    std::fs::write(&path, "mode = \"dub\"\nquality = \"720\"\n").unwrap();
    let c = read_config(&path).expect("an old config loads");
    assert_eq!(c.mode, "dub");
    write_config(&path, &c).expect("write");
    let body = std::fs::read_to_string(&path).unwrap();
    assert!(body.contains("download_quality = \"best\""), "{body}");
    assert!(!body.contains("720"), "{body}");
    assert!(!body.lines().any(|l| l.starts_with("quality ")), "{body}");
}

#[test]
fn download_quality_round_trips_through_disk() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("config.toml");
    std::fs::write(&path, "download_quality = \"720\"\n").unwrap();
    let c = read_config(&path).expect("read");
    write_config(&path, &c).expect("write");
    let body = std::fs::read_to_string(&path).unwrap();
    assert!(body.contains("download_quality = \"720\""), "{body}");
}

#[test]
fn auto_play_next_defaults_to_false() {
    // The toggle must be opt-in. Existing users (no field in their
    // config.toml) shouldn't suddenly find episodes auto-advancing
    // after an upgrade.
    assert!(!Config::default().auto_play_next);
}

#[test]
fn auto_skip_defaults_to_false() {
    // Same opt-in rationale: existing users shouldn't suddenly
    // lose the OP/ED on upgrade. Many fans actively want to
    // hear the OP at least the first time.
    let c = Config::default();
    assert!(!c.auto_skip_op);
    assert!(!c.auto_skip_ed);
}

#[test]
fn use_custom_player_controls_defaults_to_true() {
    // The native Chromium controls bar is functional but plain;
    // the custom overlay carries the per-show accent color, keeps
    // the Skip OP/Outro overlay visible during fullscreen, and is
    // the chrome the M3 design direction (§7) actually targets.
    // Native is the strictly inferior option for ani-gui's
    // top-priority UI surface, so a fresh install should pick the
    // designed experience by default. Existing users who already
    // wrote `use_custom_player_controls = false` keep that —
    // serde's deserializer respects the file, this default only
    // covers the absent-field case (fresh install / upgraded user
    // whose config predates the field landing).
    assert!(Config::default().use_custom_player_controls);
}

#[test]
fn a_written_config_carries_no_auto_pip_setting() {
    // Leaving the player stops and unloads its video, so there is no
    // choice left between pausing it and popping it out into
    // picture-in-picture on the way out, and nothing to write down.
    let body = toml::to_string_pretty(&Config::default()).expect("serialize");
    assert!(!body.contains("disable_auto_pip_on_leave"), "{body}");
}

#[test]
fn a_config_written_with_the_auto_pip_setting_still_loads() {
    // Every install that ever saved Settings has the key on disk; it
    // must read as a config like any other, keeping what else it says.
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("config.toml");
    std::fs::write(&path, "mode = \"dub\"\ndisable_auto_pip_on_leave = false\n").unwrap();
    let c = read_config(&path).expect("an obsolete key is not an error");
    assert_eq!(c.mode, "dub");
}

#[test]
fn cache_resolutions_defaults_to_false() {
    // Clean resolve is the default: a cached row can pin a day-one
    // master URL, and its worse encode, for up to a week. Users who
    // want ~0.5s replays opt in and take that trade knowingly —
    // including everyone upgrading from a build where caching was
    // unconditional.
    assert!(!Config::default().cache_resolutions);
}

#[test]
fn cache_resolutions_round_trips_through_toml() {
    let c = Config {
        cache_resolutions: true,
        ..Config::default()
    };
    let s = toml::to_string(&c).unwrap();
    let parsed: Config = toml::from_str(&s).unwrap();
    assert!(parsed.cache_resolutions);
}

#[test]
fn cache_resolutions_absent_in_old_config_decodes_as_false() {
    let body = "mode = \"sub\"\nquality = \"best\"\n";
    let cfg: Config = toml::from_str(body).unwrap();
    assert!(!cfg.cache_resolutions);
}

#[test]
fn auto_play_next_round_trips_through_toml() {
    let c = Config {
        auto_play_next: true,
        ..Config::default()
    };
    let s = toml::to_string(&c).unwrap();
    let parsed: Config = toml::from_str(&s).unwrap();
    assert!(parsed.auto_play_next);
}

#[test]
fn auto_play_next_absent_in_old_config_decodes_as_false() {
    // Pre-existing config.toml files don't have this field. Thanks
    // to #[serde(default)] on the struct they should still parse,
    // with the missing field defaulting to false.
    let body = "mode = \"sub\"\nquality = \"best\"\n";
    let cfg: Config = toml::from_str(body).unwrap();
    assert!(!cfg.auto_play_next);
}

#[test]
fn round_trips_through_toml() {
    let c = Config {
        locale: "pt-BR".into(),
        ..Config::default()
    };
    let s = toml::to_string(&c).unwrap();
    let parsed: Config = toml::from_str(&s).unwrap();
    assert_eq!(c, parsed);
}

#[test]
fn syncplay_binary_round_trips_through_toml() {
    // User can override the binary path in settings (Windows
    // users often install Syncplay outside PATH). The override
    // must survive a TOML round-trip or the user's choice resets
    // every launch.
    let c = Config {
        syncplay_binary: "/opt/syncplay/syncplay".into(),
        ..Config::default()
    };
    let s = toml::to_string(&c).unwrap();
    let parsed: Config = toml::from_str(&s).unwrap();
    assert_eq!(parsed.syncplay_binary, "/opt/syncplay/syncplay");
}

#[test]
fn syncplay_binary_absent_in_old_config_decodes_with_default() {
    // Pre-Syncplay-feature config.toml files don't have this
    // field — they must decode with the per-OS default so
    // existing users don't get a sudden "missing setting" error.
    let body = "external_player = \"mpv\"\n";
    let cfg: Config = toml::from_str(body).unwrap();
    assert_eq!(cfg.syncplay_binary, default_syncplay_binary());
}

#[test]
fn primary_account_defaults_to_empty() {
    // No explicit choice on a fresh install; the UI falls back to
    // its AniList-first precedence rather than forcing a provider.
    assert_eq!(Config::default().primary_account, "");
}

#[test]
fn primary_account_round_trips_through_toml() {
    let c = Config {
        primary_account: "mal".into(),
        ..Config::default()
    };
    let s = toml::to_string(&c).unwrap();
    let parsed: Config = toml::from_str(&s).unwrap();
    assert_eq!(parsed.primary_account, "mal");
}

#[test]
fn primary_account_absent_in_old_config_decodes_as_empty() {
    // Pre-picker config.toml files don't have this field; serde's
    // struct-level default must decode them with an empty choice.
    let body = "mode = \"sub\"\nquality = \"best\"\n";
    let cfg: Config = toml::from_str(body).unwrap();
    assert_eq!(cfg.primary_account, "");
}

#[test]
fn external_player_kind_round_trips_through_toml() {
    // The kind picker in settings persists this value to disk; if it
    // doesn't survive a TOML round-trip, the user's choice resets
    // every launch.
    use crate::commands::external_player::ExternalPlayerKind;
    let c = Config {
        external_player_kind: ExternalPlayerKind::Vlc,
        ..Config::default()
    };
    let s = toml::to_string(&c).unwrap();
    let parsed: Config = toml::from_str(&s).unwrap();
    assert_eq!(parsed.external_player_kind, ExternalPlayerKind::Vlc);
}

#[test]
fn external_player_kind_absent_in_old_config_decodes_as_mpv() {
    // Pre-existing config.toml files don't have this field — they
    // must decode with the default Mpv kind so existing users don't
    // get a sudden behaviour change on upgrade.
    use crate::commands::external_player::ExternalPlayerKind;
    let body = "external_player = \"mpv\"\n";
    let cfg: Config = toml::from_str(body).unwrap();
    assert_eq!(cfg.external_player_kind, ExternalPlayerKind::Mpv);
}

#[test]
fn external_player_custom_args_round_trips_through_toml() {
    // The Custom kind needs the args template to survive disk
    // round-trips — otherwise picking Custom and writing a template
    // resets every launch.
    let c = Config {
        external_player_custom_args: "--ref={referer} --title={title} {url}".into(),
        ..Config::default()
    };
    let s = toml::to_string(&c).unwrap();
    let parsed: Config = toml::from_str(&s).unwrap();
    assert_eq!(
        parsed.external_player_custom_args,
        "--ref={referer} --title={title} {url}"
    );
}

#[test]
fn external_player_custom_args_defaults_to_empty_string() {
    // A fresh install has nothing to spawn with under Custom — the
    // empty default is the trigger for build_argv_custom's bare-URL
    // fallback.
    let c = Config::default();
    assert!(c.external_player_custom_args.is_empty());
}

#[test]
fn read_config_returns_defaults_when_file_missing() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("nope.toml");
    let c = read_config(&path).expect("ok");
    assert_eq!(c, Config::default());
}

#[test]
fn write_then_read_round_trips_through_disk() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("nested").join("config.toml");
    let c = Config {
        mode: "dub".into(),
        external_player: "vlc".into(),
        ..Config::default()
    };
    write_config(&path, &c).expect("write");
    let back = read_config(&path).expect("read");
    assert_eq!(back, c);
}

#[test]
fn write_config_is_atomic_via_temp_rename() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("config.toml");
    write_config(&path, &Config::default()).unwrap();
    // The .new sidecar should not survive the write.
    let sidecar = path.with_extension("toml.new");
    assert!(!sidecar.exists(), "atomic-rename leaves no .new behind");
}

// Defaults stand for a file that is not there, and only for that. The
// app takes what it is given for the viewer's own settings, and its next
// save writes them out whole.
#[cfg(unix)]
#[test]
fn read_config_rejects_a_file_it_cannot_look_for() {
    let dir = tempfile::tempdir().expect("tempdir");
    let not_a_folder = dir.path().join("ani-gui");
    std::fs::write(&not_a_folder, "").expect("write");
    let r = read_config(&not_a_folder.join("config.toml"));
    assert!(matches!(r, Err(AniError::Io)), "got {r:?}");
}

#[test]
fn read_config_rejects_non_toml_body() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("config.toml");
    std::fs::write(&path, "this is not toml: [[[").unwrap();
    let r = read_config(&path);
    assert!(matches!(r, Err(AniError::Config)));
}

#[test]
fn watch_order_defaults_to_linked() {
    assert_eq!(Config::default().watch_order, "linked");
}

#[test]
fn watch_order_round_trips_through_toml() {
    let c = Config {
        watch_order: "released".into(),
        ..Config::default()
    };
    let s = toml::to_string(&c).unwrap();
    let parsed: Config = toml::from_str(&s).unwrap();
    assert_eq!(parsed.watch_order, "released");
}

#[test]
fn watch_order_absent_in_old_config_decodes_as_linked() {
    let body = "mode = \"sub\"\nquality = \"best\"\n";
    let cfg: Config = toml::from_str(body).unwrap();
    assert_eq!(cfg.watch_order, "linked");
}

#[test]
fn an_unknown_watch_order_decodes_as_linked() {
    // A newer build may write an order this one does not know: it
    // degrades to the default instead of failing the whole file.
    let body = "watch_order = \"story\"\n";
    let cfg: Config = toml::from_str(body).unwrap();
    assert_eq!(cfg.watch_order, "linked");
}

#[test]
fn an_unknown_watch_order_from_the_settings_page_reads_as_linked() {
    let mut v = serde_json::to_value(Config::default()).unwrap();
    v["watch_order"] = serde_json::json!("Released");
    let cfg: Config = serde_json::from_value(v).unwrap();
    assert_eq!(cfg.watch_order, "linked");
}

#[test]
fn a_config_with_no_list_of_switched_off_sources_switches_none_off_and_writes_none() {
    let read: Config = toml::from_str("locale = \"en\"\n").expect("read");
    assert!(read.sources_off.is_empty());
    assert!(Config::default().sources_off.is_empty());
    let body = written(&Config::default());
    assert!(!body.contains("sources_off"), "{body}");
}

#[test]
fn the_list_of_switched_off_sources_is_read_and_written_as_it_stands() {
    // The file keeps names as written: which of them a build knows is
    // for the switches to read (`crate::sources::switches`), so a name
    // a later build added survives a round trip through this one.
    let read: Config =
        toml::from_str("sources_off = [\"first\", \"a-later-one\"]\n").expect("read");
    assert_eq!(read.sources_off, ["first", "a-later-one"]);
    let again: Config = toml::from_str(&written(&read)).expect("read back");
    assert_eq!(again, read);
}

/// A config that differs from the default, to tell the writes apart.
fn dubbed() -> Config {
    Config {
        mode: "dub".into(),
        ..Config::default()
    }
}

#[test]
fn a_config_write_that_fails_leaves_no_new_file_behind() {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("config.toml");
    crate::whole_file_cases::folder_at(&path);

    assert!(matches!(write_config(&path, &dubbed()), Err(AniError::Io)));

    assert!(!crate::whole_file_cases::sidecar(&path, ".new").exists());
}

#[test]
fn a_read_only_new_file_an_earlier_write_left_does_not_block_the_config() {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("config.toml");
    crate::whole_file_cases::stale_read_only(&crate::whole_file_cases::sidecar(&path, ".new"));

    write_config(&path, &dubbed()).expect("written");

    assert_eq!(read_config(&path).expect("read"), dubbed());
    assert!(!crate::whole_file_cases::sidecar(&path, ".new").exists());
}

#[cfg(unix)]
#[test]
fn a_read_only_config_is_replaced_where_unix_allows_it() {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("config.toml");
    write_config(&path, &Config::default()).expect("written");
    crate::whole_file_cases::read_only(&path);

    write_config(&path, &dubbed()).expect("replaced");

    assert_eq!(read_config(&path).expect("read"), dubbed());
}

#[cfg(windows)]
#[test]
fn a_read_only_config_is_refused_and_kept() {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("config.toml");
    write_config(&path, &Config::default()).expect("written");
    crate::whole_file_cases::read_only(&path);

    assert!(matches!(write_config(&path, &dubbed()), Err(AniError::Io)));

    assert_eq!(read_config(&path).expect("read"), Config::default());
    assert!(crate::whole_file_cases::is_read_only(&path));
    assert!(!crate::whole_file_cases::sidecar(&path, ".new").exists());
    crate::whole_file_cases::writable_again(&path);
}

/// A settings file that is there and cannot be reached is not a fresh
/// install: its defaults would be shown as the user's settings.
#[test]
fn read_config_out_of_reach_is_an_error() {
    for case in crate::unreachable_cases::all("config.toml") {
        let path = case.app.join("config.toml");
        std::fs::write(&path, "locale = \"ja\"\n").expect("written");
        if !case.out_of_reach() {
            continue;
        }
        assert!(read_config(&path).is_err(), "{}", case.name);
    }
}

/// A save while the settings file is out of reach is refused, and the
/// link stays to bring the user's own settings back.
#[test]
fn write_config_out_of_reach_fails_and_leaves_the_link() {
    for case in crate::unreachable_cases::all("config.toml") {
        let path = case.app.join("config.toml");
        std::fs::write(&path, "locale = \"ja\"\n").expect("written");
        if !case.out_of_reach() {
            continue;
        }
        assert!(
            write_config(&path, &Config::default()).is_err(),
            "{}",
            case.name
        );
        assert!(case.still_linked(), "{}", case.name);
        case.back();
        assert_eq!(
            read_config(&path).expect("back").locale,
            "ja",
            "{}",
            case.name
        );
    }
}

/// A settings file linked to one kept elsewhere stays linked, and that
/// file is the one saved.
#[test]
fn write_config_through_a_link_keeps_it() {
    for case in crate::unreachable_cases::linked("config.toml", b"locale = \"ja\"\n") {
        let path = case.app.join("config.toml");
        let mut cfg = read_config(&path).expect("read through the link");
        assert_eq!(cfg.locale, "ja", "{}", case.name);
        cfg.locale = "pt-BR".into();
        write_config(&path, &cfg).expect("saved");
        assert!(case.still_linked(), "{}", case.name);
        assert_eq!(
            read_config(&case.real).expect("the file").locale,
            "pt-BR",
            "{}",
            case.name
        );
    }
}
