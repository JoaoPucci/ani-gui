use super::*;

proptest::proptest! {
    // The block predicate is a shared contract between the
    // episode-probe walk, the detail-year probe, and the resolve
    // walk's stop condition: exactly the refusal shapes, nothing
    // not-found-shaped.
    #[test]
    fn provider_block_is_exactly_the_refusal_shaped_statuses(
        status in proptest::num::u16::ANY,
    ) {
        let want = status == 403 || status == 429 || status >= 500;
        proptest::prop_assert_eq!(
            AniError::Upstream { status }.is_provider_block(),
            want
        );
    }
}

proptest::proptest! {
    /// The statuses that mean the resource asked for is absent —
    /// 404 and 410 — and nothing else: a block is the provider
    /// refusing this client, a 400 or 401 is the provider rejecting
    /// this request, and neither says the episode is missing.
    #[test]
    fn not_found_shaped_is_exactly_absence(status in proptest::num::u16::ANY) {
        let want = status == 404 || status == 410;
        proptest::prop_assert_eq!(AniError::Upstream { status }.is_not_found_shaped(), want);
        proptest::prop_assert!(
            !(want && AniError::Upstream { status }.is_provider_block()),
            "absence and a block are disjoint"
        );
    }
}

proptest::proptest! {
    /// `unless_absent` reads exactly absence as no answer: an answer
    /// comes through as one, an absent status as `Ok(None)`, and every
    /// other upstream status — and every other error — unchanged.
    #[test]
    fn unless_absent_reads_exactly_absence_as_none(
        status in proptest::num::u16::ANY,
        value in proptest::num::u32::ANY,
        other in 0usize..4,
    ) {
        proptest::prop_assert_eq!(AniError::unless_absent(Ok(value)).ok(), Some(Some(value)));
        let upstream = AniError::unless_absent::<u32>(Err(AniError::Upstream { status }));
        if status == 404 || status == 410 {
            proptest::prop_assert!(matches!(upstream, Ok(None)), "{upstream:?}");
        } else {
            proptest::prop_assert!(
                matches!(upstream, Err(AniError::Upstream { status: s }) if s == status),
                "{upstream:?}"
            );
        }
        let err = [
            AniError::Network,
            AniError::InvalidToken,
            AniError::Timeout,
            AniError::RateLimited { retry_after_secs: Some(u64::from(status)), refused_by: None },
        ][other].clone();
        let key = err.key();
        let passed = AniError::unless_absent::<u32>(Err(err));
        proptest::prop_assert!(
            matches!(&passed, Err(e) if e.key() == key),
            "{passed:?}"
        );
    }
}

proptest::proptest! {
    /// A tracker's non-success status reads as its rejection exactly for
    /// a 4xx that is not transient (408 timeout, 425 too early, 429 rate
    /// limit), answered 422 and never retried; any other status, the
    /// transient 4xx among them, is the upstream failing — 502, or 429
    /// passed through — and the renderer asks again. A rejected 404/410
    /// is still absence.
    #[test]
    fn a_tracker_status_is_a_rejection_exactly_for_a_permanent_4xx(status in 100u16..600) {
        let err = AniError::from_tracker_status(status);
        let transient = matches!(status, 408 | 425 | 429);
        if (400..500).contains(&status) && !transient {
            proptest::prop_assert!(
                matches!(err, AniError::TrackerRejected { status: s } if s == status),
                "{err:?}"
            );
            proptest::prop_assert_eq!(err.http_status_code(), 422);
        } else {
            proptest::prop_assert!(
                matches!(err, AniError::Upstream { status: s } if s == status),
                "{err:?}"
            );
            proptest::prop_assert_ne!(err.http_status_code(), 422);
        }
        proptest::prop_assert_eq!(err.is_not_found_shaped(), status == 404 || status == 410);
    }
}

#[test]
fn a_tracker_that_could_not_answer_in_time_is_asked_again() {
    // 408 and 425 say the tracker did not take the request this time,
    // 429 that it is busy: none is an answer about the request, so none
    // may reach the renderer as the 422 it never retries.
    for (status, http) in [(408, 502), (425, 502), (429, 429)] {
        let err = AniError::from_tracker_status(status);
        assert!(
            matches!(err, AniError::Upstream { status: s } if s == status),
            "{err:?}"
        );
        assert_eq!(err.http_status_code(), http, "{status}");
    }
}

#[test]
fn rate_limits_block_and_verdicts_do_not() {
    assert!(AniError::RateLimited {
        retry_after_secs: None,
        refused_by: None
    }
    .is_provider_block());
    assert!(!AniError::NoResults.is_provider_block());
    assert!(!AniError::Network.is_provider_block());
}

#[test]
fn rate_limited_maps_to_429_and_a_dedicated_key() {
    // The typed rate-limit answer (the provider's in-band "Too many
    // requests" GraphQL payload) must surface as HTTP 429 so the
    // frontend can distinguish "wait a few seconds" from a
    // generic upstream failure, and carry its own i18n key.
    let e = AniError::RateLimited {
        retry_after_secs: Some(9),
        refused_by: None,
    };
    assert_eq!(e.http_status_code(), 429);
    assert_eq!(e.key(), "error.network.rate_limited");
}

#[test]
fn every_variant_has_a_stable_key() {
    // Every variant, from the one list the compiler holds to the enum.
    let cases = super::variants::every_variant();
    for c in cases {
        let k = c.key();
        assert!(
            k.starts_with("error."),
            "every error key starts with 'error.': got {k:?} for {c:?}"
        );
        assert!(!k.is_empty());
    }
}

#[test]
fn serializes_with_kind_discriminator() {
    let err = AniError::NoResults;
    let s = serde_json::to_string(&err).expect("serializes");
    assert!(s.contains("\"kind\""), "serialized form has kind tag: {s}");
    assert!(s.contains("no_results"), "snake_case discriminant: {s}");
}

#[test]
fn ffmpeg_missing_serializes_with_a_dedicated_kind_and_key() {
    // A download with no usable tool used to reach the user as a
    // generic "Download failed" tooltip with nothing actionable in
    // it. The dedicated variant is what lets the frontend render a
    // modal pointing at the official download page instead, so its
    // serialized shape is part of that contract rather than an
    // implementation detail.
    let err = AniError::FfmpegMissing;
    let s = serde_json::to_string(&err).expect("serializes");
    assert!(
        s.contains("\"kind\":\"ffmpeg_missing\""),
        "snake_case kind: {s}"
    );
    assert_eq!(err.key(), "error.download.ffmpeg_missing");
}

#[test]
fn syncplay_spawn_failed_carries_the_configured_binary_name() {
    // Mirror of player_spawn_failed: the frontend's ErrorOverlay
    // names which binary failed and links to syncplay.pl so the
    // user can install or fix their path. Pin the JSON shape +
    // i18n key.
    let err = AniError::SyncplaySpawnFailed {
        binary: "syncplay".into(),
    };
    let s = serde_json::to_string(&err).expect("serializes");
    assert!(
        s.contains("\"binary\":\"syncplay\""),
        "serialized form has binary field: {s}"
    );
    assert!(
        s.contains("\"kind\":\"syncplay_spawn_failed\""),
        "serialized form has snake_case kind: {s}"
    );
    assert_eq!(err.key(), "error.syncplay.spawn_failed");
}

#[test]
fn player_spawn_failed_carries_the_configured_binary_name() {
    // The frontend toast should be able to name *which* player
    // failed — generic "missing binary" wasn't actionable. Pin
    // that the JSON the frontend receives includes the binary.
    let err = AniError::PlayerSpawnFailed {
        binary: "vlc".into(),
    };
    let s = serde_json::to_string(&err).expect("serializes");
    assert!(
        s.contains("\"binary\":\"vlc\""),
        "serialized form has binary field: {s}"
    );
    assert!(
        s.contains("\"kind\":\"player_spawn_failed\""),
        "serialized form has snake_case kind: {s}"
    );
    assert_eq!(err.key(), "error.player.spawn_failed");
}

/// Display impl drives `tracing::error!("{err}")` lines and the
/// fallback message text in tests. Pin a representative subset
/// so a stray `#[error("…")]` rewrite gets caught.
#[test]
fn display_messages_match_thiserror_attributes() {
    // Renamed off "scraper timed out": a download transfer that ran
    // past its hour ends in this variant too, and a log line naming a
    // provider sends whoever reads it to the wrong subsystem. Display
    // is log-only — the frontend renders from `kind` and `key`.
    assert_eq!(format!("{}", AniError::Timeout), "deadline exceeded");
    assert_eq!(format!("{}", AniError::NoResults), "no results");
    assert_eq!(format!("{}", AniError::Network), "network error");
    assert_eq!(
        format!("{}", AniError::Upstream { status: 503 }),
        "upstream 503"
    );
    assert_eq!(
        format!(
            "{}",
            AniError::ParseFailed {
                detail: "stdout shape".into()
            }
        ),
        "parse failed: stdout shape"
    );
}

/// Each From impl collapses an upstream error into a single
/// `AniError` variant — the frontend never sees the underlying
/// reqwest / rusqlite / serde / toml type. A bug in one of these
/// would surface as the wrong i18n key for the user.
#[test]
fn rusqlite_error_maps_to_cache_variant() {
    let sqlite_err = rusqlite::Error::ExecuteReturnedResults;
    let mapped: AniError = sqlite_err.into();
    assert!(matches!(mapped, AniError::Cache));
    assert_eq!(mapped.key(), "error.cache.generic");
}

#[test]
fn io_error_maps_to_io_variant() {
    let io_err = std::io::Error::new(std::io::ErrorKind::NotFound, "x");
    let mapped: AniError = io_err.into();
    assert!(matches!(mapped, AniError::Io));
    assert_eq!(mapped.key(), "error.io.generic");
}

#[test]
fn serde_error_carries_its_detail_into_parse_failed() {
    // The detail field is for logs, not user-facing copy. Pin
    // that the conversion preserves it so debugging stays sane.
    let serde_err = serde_json::from_str::<u32>("not a number").unwrap_err();
    let mapped: AniError = serde_err.into();
    match mapped {
        AniError::ParseFailed { detail } => assert!(!detail.is_empty()),
        other => panic!("expected ParseFailed, got {other:?}"),
    }
}

#[test]
fn upstream_429_surfaces_as_too_many_requests() {
    // A tracker rate-limit (429) must reach the frontend as 429 so the
    // list editor can show a "rate-limited, try again" message instead of
    // a generic failure; every other upstream status still collapses to
    // 502 (a generic bad-gateway).
    assert_eq!(AniError::Upstream { status: 429 }.http_status_code(), 429);
    assert_eq!(AniError::Upstream { status: 500 }.http_status_code(), 502);
    assert_eq!(AniError::Upstream { status: 503 }.http_status_code(), 502);
}

#[test]
fn toml_error_maps_to_config_variant() {
    let toml_err: toml::de::Error =
        toml::from_str::<toml::Value>("not = valid = toml").unwrap_err();
    let mapped: AniError = toml_err.into();
    assert!(matches!(mapped, AniError::Config));
    assert_eq!(mapped.key(), "error.config.parse");
}

/// The show was found and the episode was not, or has no stream in
/// the mode: the episode's verdict, distinct from a title the
/// catalogue lacks, so the page can say which. Not found, like the
/// miss; not a block; its own key.
#[test]
fn an_unavailable_episode_is_its_own_not_found() {
    let e = AniError::EpisodeUnavailable;
    assert_eq!(e.http_status_code(), 404);
    assert_eq!(e.key(), "error.play.episode_unavailable");
    assert!(!e.is_provider_block());
    let json = serde_json::to_value(&e).expect("serializes");
    assert_eq!(json["kind"], "episode_unavailable");
}

/// Nothing served the episode, and a source that might have could not
/// be asked or did not answer: the episode cannot be played right now.
/// Its own key, so the page does not say the episode is missing; a
/// service-unavailable status, since it is a state that passes.
#[test]
fn an_episode_not_playable_right_now_is_its_own_verdict() {
    let e = AniError::NotPlayableNow;
    assert_eq!(e.http_status_code(), 503);
    assert_eq!(e.key(), "error.play.not_playable_now");
    assert!(!e.is_provider_block());
    let json = serde_json::to_value(&e).expect("serializes");
    assert_eq!(json["kind"], "not_playable_now");
}

/// Every file served for a dub was the original audio: the episode
/// has no dub. Its own key, so the page can offer the subtitled
/// version rather than say the episode is missing; not found, since a
/// retry finds the same files; whether a source served the sub rides
/// along.
#[test]
fn an_episode_with_no_dub_is_its_own_verdict() {
    for sub_served in [true, false] {
        let e = AniError::NoDub { sub_served };
        assert_eq!(e.http_status_code(), 404);
        assert_eq!(e.key(), "error.play.no_dub");
        assert!(!e.is_provider_block());
        let json = serde_json::to_value(&e).expect("serializes");
        assert_eq!(json["kind"], "no_dub");
        assert_eq!(json["sub_served"], sub_served);
    }
}

#[test]
fn a_download_tool_that_exited_has_its_own_key() {
    // A download tool exiting non-zero answered with the parse-failure
    // key, whose copy says the service sent something unreadable — the
    // wrong story for a local tool stopping, once the renderer shows a
    // key's message.
    let e = AniError::Scraper {
        failure: crate::error::DownloadToolFailure::Exited,
    };
    assert_eq!(e.key(), "error.download.tool_failed");
}

/// The backend's error keys, published for the renderer's catalogues.
/// `backend/error-keys.json` is what `tests/arch/error_keys.sh` holds
/// every locale's `backend.json` to, and this test is what holds that
/// file to the variants (`error::variants`, which a new variant does
/// not compile past): a variant's key added, renamed or dropped fails
/// here until the file says the same. A key chosen by a field value
/// the list has no pair for is the one it cannot see; see
/// `error_variants_test.rs`.
#[test]
fn the_published_key_list_is_every_variants_key() {
    let keys: std::collections::BTreeSet<&str> = super::variants::every_variant()
        .iter()
        .map(AniError::key)
        .collect();
    let want = format!(
        "{}\n",
        serde_json::to_string_pretty(&keys).expect("a list of strings serializes")
    );
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/error-keys.json");
    let have = std::fs::read_to_string(path).unwrap_or_default();
    assert!(
        have == want,
        "{path} is not the backend's key list. Replace its contents with:\n{want}"
    );
}

/// The show was found and its stream server did not serve: the
/// chain's verdict for a transport failure, a timeout or an unplayable
/// answer met past the searches, with the stage and host for the log.
/// Its own key, so the renderer can say the source's video server did
/// not serve the episode instead of telling the user to check a
/// connection the searches got through on; a gateway status, since a
/// server the app asked did not serve; neither a block nor absence.
#[test]
fn a_stream_server_that_did_not_serve_is_its_own_verdict() {
    let e = AniError::StreamServerFailed {
        stage: "embed",
        host: Some("zokoanime.video".into()),
    };
    assert_eq!(e.key(), "error.play.stream_server_failed");
    assert_eq!(e.http_status_code(), 502);
    assert!(!e.is_provider_block());
    assert!(!e.is_not_found_shaped());
    let json = serde_json::to_value(&e).expect("serializes");
    assert_eq!(json["kind"], "stream_server_failed");
    assert_eq!(json["stage"], "embed");
    assert_eq!(json["host"], "zokoanime.video");
}

/// The line that logs a failed resolution prints the error, and this
/// one has to say which host failed at which stage — or the next
/// report of a stream server failing is as untraceable as the
/// connection-blaming copy it replaces was.
#[test]
fn the_stream_server_verdict_names_its_stage_and_host_for_the_log() {
    let named = AniError::StreamServerFailed {
        stage: "embed",
        host: Some("zokoanime.video".into()),
    };
    assert_eq!(
        format!("{named}"),
        "stream server failed: stage=embed host=zokoanime.video"
    );
    let unnamed = AniError::StreamServerFailed {
        stage: "stream",
        host: None,
    };
    assert_eq!(
        format!("{unnamed}"),
        "stream server failed: stage=stream host=unnamed"
    );
}

/// A host whose name did not resolve has its own key, so the renderer
/// can name the host and send the user to their DNS or VPN settings.
/// The same gateway status as the transport failing, and neither a
/// block nor absence: to the walks and the breaker it is the
/// unreachable provider [`AniError::Network`] is.
#[test]
fn a_host_that_did_not_resolve_is_its_own_key_naming_the_host() {
    let e = AniError::DnsFailed {
        host: "hianime.invalid".into(),
    };
    assert_eq!(e.key(), "error.network.dns_failed");
    assert_eq!(e.http_status_code(), 503);
    assert!(!e.is_provider_block());
    assert!(!e.is_not_found_shaped());
    let json = serde_json::to_value(&e).expect("serializes");
    assert_eq!(json["kind"], "dns_failed");
    assert_eq!(json["host"], "hianime.invalid");
    assert_eq!(format!("{e}"), "dns lookup failed: hianime.invalid");
}
