//! The transport's own tests: binary resolution and failover
//! order, the child's argv, the subprocess itself, and log redaction.
//! The provider clients' tests stay with each client.

use super::*;

// ── transport resolution ────────────────────────────────────────────

#[cfg(unix)]
fn stage_exe(dir: &std::path::Path, name: &str) {
    use std::os::unix::fs::PermissionsExt;
    let p = dir.join(name);
    std::fs::write(&p, "#!/bin/sh\nexit 0\n").expect("write stub");
    let mut perms = std::fs::metadata(&p).expect("meta").permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(&p, perms).expect("chmod");
}

#[cfg(windows)]
#[test]
fn resolve_finds_the_exe_suffixed_curl_on_windows() {
    // The system curl ships as curl.exe; a resolve that only checks
    // the bare failover names never finds it and the transport dies
    // with Network on every Windows machine.
    let dir = tempfile::tempdir().expect("tmp");
    std::fs::write(dir.path().join("curl.exe"), "MZ").expect("write stub");
    let path_env = dir.path().display().to_string();
    let fetch = CurlImpersonateFetch::resolve(None, &path_env).expect("resolved");
    assert!(fetch.exe().ends_with("curl.exe"));
}

#[cfg(unix)]
#[test]
fn resolve_prefers_impersonate_names_over_plain_curl() {
    let dir = tempfile::tempdir().expect("tmp");
    stage_exe(dir.path(), "curl");
    stage_exe(dir.path(), "curl_chrome136");
    let path_env = dir.path().display().to_string();
    let fetch = CurlImpersonateFetch::resolve(None, &path_env).expect("resolved");
    assert!(fetch.exe().ends_with("curl_chrome136"));
}

#[cfg(unix)]
#[test]
fn resolve_falls_back_to_plain_curl_and_then_to_none() {
    let dir = tempfile::tempdir().expect("tmp");
    stage_exe(dir.path(), "curl");
    let path_env = dir.path().display().to_string();
    let fetch = CurlImpersonateFetch::resolve(None, &path_env).expect("resolved");
    assert!(fetch.exe().ends_with("curl"));

    let empty = tempfile::tempdir().expect("tmp");
    let none_path = empty.path().display().to_string();
    assert!(CurlImpersonateFetch::resolve(None, &none_path).is_none());
}

#[cfg(unix)]
#[test]
fn resolve_prefers_the_bundled_dir_over_path() {
    let bundled = tempfile::tempdir().expect("tmp");
    let on_path = tempfile::tempdir().expect("tmp");
    stage_exe(bundled.path(), "curl_firefox135");
    stage_exe(on_path.path(), "curl_firefox135");
    let path_env = on_path.path().display().to_string();
    let fetch = CurlImpersonateFetch::resolve(Some(bundled.path()), &path_env).expect("resolved");
    assert!(fetch.exe().starts_with(bundled.path()));
}

#[test]
fn candidate_names_expand_the_platform_suffixes_bare_name_first() {
    assert_eq!(
        candidate_names("curl_chrome136", &["", ".exe"]),
        vec![
            "curl_chrome136".to_string(),
            "curl_chrome136.exe".to_string()
        ]
    );
    assert_eq!(candidate_names("curl", &[""]), vec!["curl".to_string()]);
}

#[cfg(unix)]
#[test]
fn resolve_finds_the_suffixed_binaries_windows_ships() {
    // The Windows arm of the suffix table, driven explicitly so the
    // behavior is provable on every platform: only `.exe`-shaped
    // files exist, and resolution still names one.
    let dir = tempfile::tempdir().expect("tmp");
    stage_exe(dir.path(), "curl_chrome136.exe");
    let path_env = dir.path().display().to_string();
    let fetch = CurlImpersonateFetch::resolve_with_suffixes(None, &path_env, &["", ".exe"])
        .expect("resolved");
    assert!(fetch.exe().ends_with("curl_chrome136.exe"));
}

#[cfg(unix)]
#[test]
fn resolve_keeps_the_failover_order_above_any_suffix_match() {
    // Plain `curl` exists bare while a better impersonate name exists
    // only suffixed — the failover order still decides.
    let dir = tempfile::tempdir().expect("tmp");
    stage_exe(dir.path(), "curl");
    stage_exe(dir.path(), "curl_firefox135.exe");
    let path_env = dir.path().display().to_string();
    let fetch = CurlImpersonateFetch::resolve_with_suffixes(None, &path_env, &["", ".exe"])
        .expect("resolved");
    assert!(fetch.exe().ends_with("curl_firefox135.exe"));
}

#[cfg(unix)]
#[test]
fn resolve_exhausts_the_bundled_dir_before_path() {
    // The bundled directory is the packaged, known-compatible
    // transport: ANY bundled failover name outranks every PATH
    // binary, or a system install silently bypasses the transport
    // the package validated and shipped.
    let bundled = tempfile::tempdir().expect("tmp");
    let on_path = tempfile::tempdir().expect("tmp");
    stage_exe(bundled.path(), "curl_chrome136");
    stage_exe(on_path.path(), "curl_firefox135");
    let path_env = on_path.path().display().to_string();
    let fetch = CurlImpersonateFetch::resolve(Some(bundled.path()), &path_env).expect("resolved");
    assert!(fetch.exe().starts_with(bundled.path()));
    assert!(fetch.exe().ends_with("curl_chrome136"));
}

// ── the subprocess transport itself ─────────────────────────────────

#[cfg(unix)]
fn stage_curl_stub(dir: &std::path::Path, script: &str) -> CurlImpersonateFetch {
    use std::os::unix::fs::PermissionsExt;
    let p = dir.join("curl_firefox135");
    std::fs::write(&p, format!("#!/bin/sh\n{script}\n")).expect("write stub");
    let mut perms = std::fs::metadata(&p).expect("meta").permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(&p, perms).expect("chmod");
    CurlImpersonateFetch::resolve(Some(dir), "").expect("resolve stub")
}

#[cfg(unix)]
#[tokio::test]
async fn get_splits_the_status_trailer_from_the_body() {
    let dir = tempfile::tempdir().expect("tmp");
    let fetch = stage_curl_stub(dir.path(), "printf 'hello body\n200'");
    let resp = fetch.get("https://example.test/x").await.expect("get");
    assert_eq!(resp.status, 200);
    assert_eq!(resp.body, "hello body");
}

#[cfg(unix)]
#[tokio::test]
async fn get_maps_curls_transfer_failure_marker_to_network() {
    // curl writes 000 as the status when the transfer itself failed.
    let dir = tempfile::tempdir().expect("tmp");
    let fetch = stage_curl_stub(dir.path(), "printf '\n000'");
    let err = fetch.get("https://example.test/x").await.expect_err("000");
    assert!(matches!(err, AniError::Network));
}

#[cfg(unix)]
#[tokio::test]
async fn a_hung_transport_child_dies_with_the_dropped_deadline() {
    // kill_on_drop is the difference between a timeout and a leak:
    // the dropped output() future must take the child with it, or
    // every timed-out request parks a curl for its full hang.
    let dir = tempfile::tempdir().expect("tmp");
    let pidfile = dir.path().join("child.pid");
    let fetch = stage_curl_stub(
        dir.path(),
        &format!(
            "echo $$ >{}\nsleep 600",
            crate::stub_file::sh_quote(&pidfile)
        ),
    )
    .with_deadline(std::time::Duration::from_millis(300));
    let err = fetch
        .get("https://example.test/x")
        .await
        .expect_err("deadline");
    assert!(matches!(err, AniError::Timeout));
    let pid = std::fs::read_to_string(&pidfile)
        .expect("pidfile")
        .trim()
        .to_string();
    // The kill lands at drop; give the reap a moment, then require
    // the pid gone.
    let mut alive = true;
    for _ in 0..50 {
        alive = std::process::Command::new("kill")
            .args(["-0", &pid])
            .status()
            .expect("kill -0")
            .success();
        if !alive {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    assert!(
        !alive,
        "the timed-out curl child survived its dropped future"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn the_transport_child_runs_under_the_mandated_environment() {
    // §5's subprocess rule: TERM=dumb and NO_COLOR=1, so no wrapper
    // or future curl variant can shape its output by the launch
    // environment. The stub reports what it actually received.
    let dir = tempfile::tempdir().expect("tmp");
    let fetch = stage_curl_stub(dir.path(), "printf '%s %s\\n200' \"$TERM\" \"$NO_COLOR\"");
    let resp = fetch.get("https://example.test/x").await.expect("get");
    assert_eq!(resp.body, "dumb 1");
}

#[cfg(unix)]
#[tokio::test]
async fn a_failed_transfer_with_a_parsed_trailer_is_refused() {
    // curl's -w trailer reports the last HTTP status even when the
    // transfer itself then fails — exit 28 is the operation-timeout
    // arm — so a truncated body arrives with a plausible 200 trailer.
    // The exit status is the only signal separating that from a
    // complete response.
    let dir = tempfile::tempdir().expect("tmp");
    let fetch = stage_curl_stub(dir.path(), "printf 'partial body\n200'\nexit 28");
    let err = fetch.get("https://example.test/x").await.expect_err("28");
    assert!(matches!(err, AniError::Network));
}

/// curl's exit 6 is the lookup failing, and the host it names
/// survives as its own error: the play screen names it and sends the
/// user to their DNS or VPN settings, which a dropped connection's
/// copy would not.
#[cfg(unix)]
#[tokio::test]
async fn a_host_that_did_not_resolve_is_named_by_the_transport() {
    let dir = tempfile::tempdir().expect("tmp");
    let fetch = stage_curl_stub(
        dir.path(),
        "printf '\n000'\necho 'curl: (6) Could not resolve host: hianime.invalid' >&2\nexit 6",
    );
    let err = fetch
        .get("https://hianime.invalid/search?keyword=x")
        .await
        .expect_err("6");
    assert!(
        matches!(&err, AniError::DnsFailed { host } if host == "hianime.invalid"),
        "{err:?}"
    );
}

/// A held request fetched a hop at a time fails its lookup the same
/// way, and names the hop's host.
#[cfg(unix)]
#[tokio::test]
async fn a_held_request_whose_host_did_not_resolve_is_named_too() {
    let dir = tempfile::tempdir().expect("tmp");
    let fetch = stage_curl_stub(
        dir.path(),
        "echo 'curl: (6) Could not resolve host: hianime.invalid' >&2\nexit 6",
    );
    let err = fetch
        .fetch(&FetchRequest::get("https://hianime.invalid/watch").held_to_origin())
        .await
        .expect_err("6");
    assert!(
        matches!(&err, AniError::DnsFailed { host } if host == "hianime.invalid"),
        "{err:?}"
    );
}

/// The real curl on this machine, on either packaged platform, asked
/// for a name that cannot exist (RFC 6761's `.invalid`): exit 6 is
/// what it answers, so the classifier reads what curl does rather than
/// what a stub was written to say. Under a proxy variable — CI points
/// every one at a name that never resolves — curl looks the proxy up
/// first, and the name that failed is the proxy's. Skipped, and says
/// so, on a machine with no curl on PATH or with a proxy that resolves.
#[tokio::test]
async fn the_system_curls_failed_lookup_is_named_by_the_transport() {
    let path = std::env::var("PATH").unwrap_or_default();
    let Some(fetch) = CurlImpersonateFetch::resolve(None, &path) else {
        eprintln!("no curl on PATH: the system-curl lookup case did not run");
        return;
    };
    // curl reads `http_proxy` only in lowercase, `all_proxy` in either.
    let proxy = ["http_proxy", "all_proxy", "ALL_PROXY"]
        .iter()
        .find_map(|v| std::env::var(v).ok().filter(|p| !p.is_empty()))
        .and_then(|p| url::Url::parse(&p).ok());
    let want = match proxy {
        None => "ani-gui-test.invalid".to_string(),
        Some(p) => {
            let host = p.host_str().unwrap_or_default().to_string();
            let port = p.port_or_known_default().unwrap_or(80);
            if std::net::ToSocketAddrs::to_socket_addrs(&(host.as_str(), port)).is_ok() {
                // A proxy that resolves answers the request itself, and
                // what it answers is the proxy's to say.
                eprintln!("a working proxy is set: the system-curl lookup case did not run");
                return;
            }
            host
        }
    };
    let err = fetch
        .get("http://ani-gui-test.invalid/")
        .await
        .expect_err("nothing resolves .invalid");
    assert!(
        matches!(&err, AniError::DnsFailed { host } if *host == want),
        "{} answered {err:?}, wanted the lookup of {want}",
        fetch.exe().display()
    );
}

#[cfg(all(unix, target_os = "macos"))]
#[tokio::test]
async fn the_transport_pins_darwins_cipher_suites() {
    // The provider's TLS fingerprinting reads the cipher list as much
    // as the user agent; the script pins both suites on Darwin
    // (ani-cli's cipher_flag) because macOS curl builds negotiate
    // defaults the provider rejects. The stub reports the arguments
    // it was launched with.
    let dir = tempfile::tempdir().expect("tmp");
    let fetch = stage_curl_stub(dir.path(), "printf '%s\\n' \"$@\"\nprintf '\\n200'");
    let resp = fetch.get("https://example.test/x").await.expect("get");
    assert!(resp.body.contains("--ciphers"));
    assert!(resp
        .body
        .contains("ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256"));
    assert!(resp.body.contains("--tls13-ciphers"));
    assert!(resp
        .body
        .contains("TLS_AES_128_GCM_SHA256:TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256"));
}

#[cfg(all(unix, not(target_os = "macos")))]
#[tokio::test]
async fn the_transport_leaves_ciphers_to_curl_off_darwin() {
    // Everywhere else the impersonate build's own defaults ARE the
    // fingerprint — the script only pins ciphers inside its Darwin
    // case, and adding them elsewhere would change the fingerprint
    // the impersonation exists to present.
    let dir = tempfile::tempdir().expect("tmp");
    let fetch = stage_curl_stub(dir.path(), "printf '%s\\n' \"$@\"\nprintf '\\n200'");
    let resp = fetch.get("https://example.test/x").await.expect("get");
    assert!(!resp.body.contains("--ciphers"));
}

/// Linux only: ETXTBSY on exec of a write-open file is a Linux
/// guarantee. macOS permits the exec, so there is no busy executable
/// to wait out and the case would describe nothing.
#[cfg(target_os = "linux")]
#[tokio::test]
async fn the_transport_outlives_a_briefly_busy_executable() {
    // The suite stages executable stubs from many threads, and a
    // fork elsewhere in the process can still hold a stub's write fd
    // when this transport execs it — the kernel answers ETXTBSY and
    // the whole run flakes on transient weather. Holding the file
    // open for writing reproduces that race deterministically: the
    // spawn must wait out the writer instead of reporting Network.
    let dir = tempfile::tempdir().expect("tmp");
    let fetch = stage_curl_stub(dir.path(), "printf '\\n200'");
    let writer = std::fs::OpenOptions::new()
        .append(true)
        .open(dir.path().join("curl_firefox135"))
        .expect("hold the stub open for writing");
    // Let go once the spawn has found the stub busy: a spawn that came
    // to it after the release would exec at once, retry nothing, and
    // prove nothing.
    let queue = crate::held::queue(dir.path().join("curl_firefox135").display().to_string());
    let handle = tokio::spawn(async move { fetch.get("https://example.test/x").await });
    queue.joined().await;
    drop(writer);
    let resp = handle
        .await
        .expect("join")
        .expect("get retries past ETXTBSY");
    assert_eq!(resp.status, 200);
}

#[cfg(unix)]
#[tokio::test]
async fn the_transport_disables_curlrc_first() {
    // A user's ~/.curlrc can redirect output or append transfers,
    // corrupting the body this code parses. curl only honors
    // -q/--disable as the FIRST argument, so that position is the
    // contract.
    let dir = tempfile::tempdir().expect("tmp");
    let fetch = stage_curl_stub(dir.path(), "printf '%s\\n' \"$1\"\nprintf '\\n200'");
    let resp = fetch.get("https://example.test/x").await.expect("get");
    assert_eq!(resp.body.lines().next(), Some("-q"));
}

// ── the bare impersonate build and its target ───────────────────────
//
// The per-browser entries upstream ships are wrapper scripts that
// encode a fingerprint in their own flags, and on Windows they are
// `.bat` files the resolver deliberately will not name. The patched
// binary itself takes `--impersonate <target>`, which is the path
// that works on every platform we package.

#[test]
fn the_failover_list_pairs_the_bare_build_with_an_impersonation_target() {
    let bare = CURL_FAILOVER
        .iter()
        .find(|c| c.name == "curl-impersonate")
        .expect("the bare impersonate build must be a transport candidate");
    assert_eq!(
        bare.impersonate,
        Some("chrome136"),
        "the bare binary carries no fingerprint of its own — it needs the target passed"
    );
}

#[test]
fn the_bare_build_yields_to_the_wrappers_and_outranks_plain_curl() {
    let at = |n: &str| {
        CURL_FAILOVER
            .iter()
            .position(|c| c.name == n)
            .unwrap_or_else(|| panic!("{n} missing from the failover list"))
    };
    // A wrapper is preferred where one exists: it is what the Linux
    // packages stage and what the script itself reaches for, so this
    // ordering keeps the working platform's behavior unchanged.
    assert!(at("curl_firefox135") < at("curl-impersonate"));
    // But an impersonating build of any shape beats plain curl, which
    // the provider answers with its interstitial.
    assert!(at("curl-impersonate") < at("curl"));
}

#[test]
fn every_wrapper_and_plain_curl_carry_no_target() {
    for name in [
        "curl_firefox135",
        "curl_chrome136",
        "curl_chrome116",
        "curl_ff117",
        "curl",
    ] {
        let c = CURL_FAILOVER
            .iter()
            .find(|c| c.name == name)
            .unwrap_or_else(|| panic!("{name} missing from the failover list"));
        assert_eq!(
            c.impersonate, None,
            "{name} encodes its fingerprint itself, or has none to encode"
        );
    }
}

#[test]
fn a_candidate_with_a_target_passes_it_on_the_command_line() {
    let args = fetch_args(
        &FetchRequest::get("https://provider.example/anime/x"),
        Some("chrome136"),
    );
    let i = args
        .iter()
        .position(|a| a == "--impersonate")
        .expect("the target must reach the child as a flag");
    assert_eq!(args[i + 1], "chrome136");
}

#[test]
fn a_candidate_without_a_target_gets_no_impersonate_flag() {
    let args = fetch_args(&FetchRequest::get("https://provider.example/anime/x"), None);
    assert!(
        !args.iter().any(|a| a == "--impersonate"),
        "a wrapper already carries its fingerprint; passing a target too would fight it"
    );
}

/// The Windows impersonate builds link BoringSSL, which carries no
/// default CA bundle path on Windows and does not consult the system
/// certificate store on its own — every TLS verify fails (curl exit
/// 60) and each fetch surfaces as Network. `--ca-native` points the
/// child at the Windows store.
#[cfg(windows)]
#[test]
fn the_windows_child_reads_the_native_certificate_store() {
    for target in [Some("chrome136"), None] {
        let args = fetch_args(
            &FetchRequest::get("https://provider.example/anime/x"),
            target,
        );
        assert!(
            args.iter().any(|a| a == "--ca-native"),
            "without the flag a BoringSSL child on Windows fails every TLS verify"
        );
    }
}

/// Elsewhere the builds find the platform's CA store by their own
/// defaults, and the Linux packages' wrapper scripts predate the
/// flag — passing it would be at best redundant and at worst an
/// unknown-option failure.
#[cfg(not(windows))]
#[test]
fn other_platforms_keep_the_builds_own_verification_defaults() {
    for target in [Some("chrome136"), None] {
        let args = fetch_args(
            &FetchRequest::get("https://provider.example/anime/x"),
            target,
        );
        assert!(
            !args.iter().any(|a| a == "--ca-native"),
            "the flag is a Windows accommodation, not a default"
        );
    }
}

/// The signed stream URLs the transport also fetches carry their
/// credential in the path (`/stream/<token>/…`) and sometimes in the
/// query; a failure log that prints them verbatim hands out a usable
/// stream link to anyone the log is shared with. The log line keeps
/// scheme, host and the path's short segments — enough to name the
/// failing endpoint — and elides everything credential-shaped.
#[test]
fn transport_logs_elide_credential_shaped_url_parts() {
    let signed = redacted_url(
        "https://hls.provider.example/stream/lCu4egwqaEzuaBJYHn948CSqKItUfl9TaL1iuFw7i4ISHYbYkTw4rwtFlxQ7axN8/master.m3u8",
    );
    assert!(
        !signed.contains("lCu4egwqaEzu"),
        "a path segment that long is a token, not a name: {signed}"
    );
    assert!(
        signed.contains("hls.provider.example") && signed.contains("master.m3u8"),
        "host and the failing endpoint must survive redaction: {signed}"
    );

    let with_query = redacted_url("https://provider.example/browse?q=some+title");
    assert!(
        !with_query.contains("some") && !with_query.contains('?'),
        "queries carry signatures and search text; they never reach the log: {with_query}"
    );
    assert!(
        with_query.contains("/browse"),
        "the endpoint survives: {with_query}"
    );

    let ordinary = redacted_url("https://provider.example/api/frontend/anime/1234/episodes");
    assert_eq!(
        ordinary, "https://provider.example/api/frontend/anime/1234/episodes",
        "short-segment paths carry no credential and stay legible"
    );

    assert_eq!(
        redacted_url("not a url"),
        "<unparseable url>",
        "an unparseable input must not pass through verbatim"
    );
}

/// curl's own error lines can echo the failing operand — a glob
/// parse error prints the whole URL, signed query included — so the
/// captured stderr is the same leak the url field just closed.
/// Globbing is disabled (the client never builds `{}`/`[]`
/// sequences), and any URL echo that still reaches stderr is
/// replaced with its redaction before logging.
#[test]
fn the_child_never_globs_and_its_stderr_echo_is_redacted() {
    for target in [Some("chrome136"), None] {
        let args = fetch_args(
            &FetchRequest::get("https://provider.example/anime/x"),
            target,
        );
        assert!(
            args.iter().any(|a| a == "-g"),
            "an unmatched bracket in a URL makes curl print the whole operand to stderr"
        );
    }
    let url = "https://hls.provider.example/stream/lCu4egwqaEzuaBJYHn948CSqKItUfl9TaL1iuFw7i4ISHYbYkTw4rwtFlxQ7axN8/master.m3u8";
    let scrubbed = scrub_stderr(&format!("curl: (3) URL rejected: {url}"), url);
    assert!(
        !scrubbed.contains("lCu4egwqaEzu"),
        "the echoed operand must leave scrubbed stderr: {scrubbed}"
    );
    assert!(
        scrubbed.contains("URL rejected"),
        "curl's own diagnosis must survive the scrub: {scrubbed}"
    );
    let unrelated = scrub_stderr("curl: (6) Could not resolve host", url);
    assert_eq!(
        unrelated, "curl: (6) Could not resolve host",
        "stderr without the operand passes through untouched"
    );
}

/// `-s` alone suppresses curl's own error text along with the
/// progress meter, so the transport's failure log would capture an
/// empty stderr exactly when it matters. `-S` restores the error
/// line while keeping silent mode.
#[test]
fn the_child_reports_its_error_text_despite_silent_mode() {
    for target in [Some("chrome136"), None] {
        let args = fetch_args(
            &FetchRequest::get("https://provider.example/anime/x"),
            target,
        );
        assert!(
            args.iter().any(|a| a == "-sSL"),
            "silent mode without show-error logs an empty stderr on every transfer failure"
        );
    }
}

/// An impersonating build advertises the browser's Accept-Encoding
/// (gzip, br, zstd) as part of the fingerprint, so the provider
/// answers compressed. Without `--compressed` curl hands the raw
/// bytes through and the page parser sees a zstd frame instead of
/// HTML — "zero hits in an unrecognized page shape" on every search.
/// The upstream wrapper scripts pass the flag themselves; the bare
/// build the Windows package stages does not, so the argv must.
#[test]
fn the_child_decodes_the_content_encoding_it_advertises() {
    for target in [Some("chrome136"), None] {
        let args = fetch_args(
            &FetchRequest::get("https://provider.example/anime/x"),
            target,
        );
        assert!(
            args.iter().any(|a| a == "--compressed"),
            "an advertised encoding the child does not decode is a parse failure downstream"
        );
    }
}

/// The child is asked for the URL it ended on as well as the status.
/// curl follows redirects (`-L`), so the URL the operand named is not
/// always the URL the response came from, and a caller that keys a
/// referer or a per-host rule on the request is keying it on a host
/// that never served the page.
#[test]
fn the_child_reports_the_url_the_transfer_ended_on() {
    for target in [Some("chrome136"), None] {
        let args = fetch_args(
            &FetchRequest::get("https://provider.example/anime/x"),
            target,
        );
        let at = args
            .iter()
            .position(|a| a == "-w")
            .expect("the trailer is what carries both fields back");
        let format = args.get(at + 1).map(String::as_str).expect("a format");
        assert!(
            format.contains("%{url_effective}"),
            "the trailer must carry the effective URL: {format}"
        );
        assert!(
            format.contains("%{http_code}"),
            "the trailer must still carry the status: {format}"
        );
    }
}

#[test]
fn the_trailer_splits_into_the_body_the_status_and_the_url() {
    // The trailer is the last line and the status is its first
    // field. A body that ends without a newline, or whose own last
    // line reads like a trailer, still comes back whole.
    assert_eq!(
        split_trailer("hello body\n200 https://landed.test/x"),
        ("hello body", "200", "https://landed.test/x")
    );
    assert_eq!(
        split_trailer("200 https://decoy.test/\n404 https://real.test/"),
        ("200 https://decoy.test/", "404", "https://real.test/")
    );
    // A transport that reports no URL still reports its status.
    assert_eq!(split_trailer("body\n200"), ("body", "200", ""));
    assert_eq!(split_trailer("200"), ("", "200", ""));
}

#[cfg(unix)]
#[tokio::test]
async fn the_response_carries_the_url_the_transfer_ended_on() {
    // What a followed redirect looks like from here: the operand
    // named one host, the body came from another, and the response
    // says which.
    let dir = tempfile::tempdir().expect("tmp");
    let fetch = stage_curl_stub(
        dir.path(),
        "printf 'moved body\n200 https://landed.test/e/1'",
    );
    let resp = fetch.get("https://asked.test/e/1").await.expect("get");
    assert_eq!(resp.body, "moved body");
    assert_eq!(resp.url, "https://landed.test/e/1");
}

#[cfg(unix)]
#[tokio::test]
async fn an_unredirected_response_carries_the_url_that_was_asked_for() {
    let dir = tempfile::tempdir().expect("tmp");
    let fetch = stage_curl_stub(dir.path(), "printf 'body\n200 https://asked.test/e/1'");
    let resp = fetch.get("https://asked.test/e/1").await.expect("get");
    assert_eq!(resp.url, "https://asked.test/e/1");
}

#[test]
fn the_url_stays_last_whether_or_not_a_target_is_passed() {
    for target in [Some("chrome136"), None] {
        let args = fetch_args(
            &FetchRequest::get("https://provider.example/anime/x"),
            target,
        );
        assert_eq!(
            args.last().map(String::as_str),
            Some("https://provider.example/anime/x")
        );
    }
}

#[cfg(unix)]
#[test]
fn resolve_carries_the_matched_candidates_target() {
    // Windows stages only the bare binary, so resolution must land on
    // it and remember what to impersonate. Driven through the Windows
    // suffix table so the behavior is provable from any platform.
    let dir = tempfile::tempdir().expect("tmp");
    stage_exe(dir.path(), "curl-impersonate.exe");
    let path_env = dir.path().display().to_string();
    let fetch = CurlImpersonateFetch::resolve_with_suffixes(None, &path_env, &["", ".exe"])
        .expect("resolved");
    assert!(fetch.exe().ends_with("curl-impersonate.exe"));
    assert_eq!(fetch.impersonate(), Some("chrome136"));
}

#[cfg(unix)]
#[test]
fn resolve_carries_no_target_for_a_wrapper() {
    let dir = tempfile::tempdir().expect("tmp");
    stage_exe(dir.path(), "curl_firefox135");
    let path_env = dir.path().display().to_string();
    let fetch = CurlImpersonateFetch::resolve(None, &path_env).expect("resolved");
    assert_eq!(fetch.impersonate(), None);
}

// ── per-request headers ─────────────────────────────────────────────

/// A provider's endpoints can demand headers the site itself does
/// not — an AJAX listing that answers only to `X-Requested-With`, an
/// embed page that checks its `Referer` — so a request carries its
/// headers to the child, one `-H` per header, in the order given.
#[test]
fn request_headers_reach_the_child_as_header_flags() {
    let req = FetchRequest::get("https://provider.example/x")
        .header("Referer", "https://provider.example/")
        .header("X-Requested-With", "XMLHttpRequest");
    let args = fetch_args(&req, None);
    let headers: Vec<&str> = args
        .iter()
        .enumerate()
        .filter(|(_, a)| *a == "-H")
        .map(|(i, _)| args[i + 1].as_str())
        .collect();
    assert_eq!(
        headers,
        [
            "Referer: https://provider.example/",
            "X-Requested-With: XMLHttpRequest"
        ]
    );
    assert_eq!(
        args.last().map(String::as_str),
        Some("https://provider.example/x"),
        "the URL stays the operand whatever precedes it"
    );
}

#[test]
fn a_request_without_headers_adds_no_header_flags() {
    let args = fetch_args(&FetchRequest::get("https://provider.example/x"), None);
    assert!(
        !args.iter().any(|a| a == "-H"),
        "a headerless request is the argv every existing provider already gets"
    );
}

/// `get` is the convenience every URL-only caller keeps; it is the
/// same request with no headers, so a transport implements `fetch`
/// once and answers both.
#[tokio::test]
async fn get_is_a_headerless_fetch() {
    struct Recording(std::sync::Mutex<Vec<FetchRequest>>);
    #[async_trait::async_trait]
    impl Fetch for Recording {
        async fn fetch(&self, req: &FetchRequest) -> crate::error::Result<FetchResponse> {
            self.0.lock().expect("log").push(req.clone());
            Ok(FetchResponse {
                url: req.url.clone(),
                status: 200,
                body: String::new(),
            })
        }
    }
    let t = Recording(std::sync::Mutex::new(Vec::new()));
    t.get("https://provider.example/y").await.expect("ok");
    let seen = t.0.lock().expect("log").clone();
    assert_eq!(seen, vec![FetchRequest::get("https://provider.example/y")]);
    assert!(seen[0].headers.is_empty());
}

#[test]
fn a_held_request_does_not_let_curl_follow_redirects() {
    // The flags this rests on — `-sS` without `-L`, and the trailer
    // naming the redirect's target — are the same on every platform;
    // what differs (the native CA store on Windows, the cipher list on
    // macOS, the impersonation target) does not touch redirects, so
    // this holds for the Windows build as well.
    for target in [None, Some("chrome136")] {
        let held = fetch_args(
            &FetchRequest::get("https://hianime.at/search?keyword=x").held_to_origin(),
            target,
        );
        assert!(held.iter().any(|a| a == "-sS"));
        assert!(!held.iter().any(|a| a == "-sSL"), "no -L: {held:?}");
        assert!(held.iter().any(|a| a == "\n%{http_code} %{redirect_url}"));
        let free = fetch_args(
            &FetchRequest::get("https://hianime.at/search?keyword=x"),
            target,
        );
        assert!(free.iter().any(|a| a == "-sSL"));
        assert!(free.iter().any(|a| a == "\n%{http_code} %{url_effective}"));
    }
}

#[tokio::test]
async fn a_held_request_gives_up_on_a_same_origin_redirect_loop() {
    use wiremock::matchers::method;
    let Some(curl) =
        CurlImpersonateFetch::resolve(None, &std::env::var("PATH").unwrap_or_default())
    else {
        eprintln!("no curl on PATH; skipping");
        return;
    };
    let server = wiremock::MockServer::start().await;
    wiremock::Mock::given(method("GET"))
        .respond_with(wiremock::ResponseTemplate::new(302).insert_header("location", "/again"))
        .mount(&server)
        .await;
    let req = FetchRequest::get(format!("{}/start", server.uri())).held_to_origin();
    assert!(matches!(curl.fetch(&req).await, Err(AniError::Network)));
    let asked = server.received_requests().await.expect("recorded").len();
    assert_eq!(
        asked,
        MAX_SAME_ORIGIN_HOPS + 1,
        "bounded, one transfer per hop"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_held_requests_hops_share_one_deadline() {
    // curl's own -L bounded a whole redirect chain by one transfer's
    // deadline. Followed a hop at a time, each hop is its own
    // transfer: the chain as a whole must still end at the request's
    // deadline, not at one deadline per hop.
    use wiremock::matchers::{method, path};
    let Some(curl) =
        CurlImpersonateFetch::resolve(None, &std::env::var("PATH").unwrap_or_default())
    else {
        eprintln!("no curl on PATH; skipping");
        return;
    };
    let curl = curl.with_deadline(std::time::Duration::from_millis(600));
    let server = wiremock::MockServer::start().await;
    let hop = std::time::Duration::from_millis(250);
    for n in 0..6 {
        wiremock::Mock::given(method("GET"))
            .and(path(format!("/hop{n}")))
            .respond_with(
                wiremock::ResponseTemplate::new(302)
                    .insert_header("location", format!("/hop{}", n + 1).as_str())
                    .set_delay(hop),
            )
            .mount(&server)
            .await;
    }
    wiremock::Mock::given(method("GET"))
        .and(path("/hop6"))
        .respond_with(wiremock::ResponseTemplate::new(200).set_body_string("arrived"))
        .mount(&server)
        .await;
    let req = FetchRequest::get(format!("{}/hop0", server.uri())).held_to_origin();
    // Loose by design: it catches a call that stops the chain and then
    // lingers far past the deadline, and keeps a hung curl from hanging
    // the suite. The hop count below is what pins the deadline itself.
    let got = tokio::time::timeout(std::time::Duration::from_secs(10), curl.fetch(&req))
        .await
        .expect("the call returned soon after its deadline");
    // A deadline per hop never runs out — each hop answers well inside
    // one — and the chain arrives.
    assert!(matches!(got, Err(AniError::Timeout)), "{got:?}");
    // And the chain ended at the deadline, not after it: each hop takes
    // at least `hop`, so no more than three can begin inside 600 ms.
    // That bound holds however slow the machine is — slowness only
    // means fewer — where a wall-clock bound on the whole call would
    // count the machine's own delays against the chain.
    let asked = server.received_requests().await.expect("recorded").len();
    assert!(
        asked <= 3,
        "the chain went on past the deadline: {asked} hops asked"
    );
}

#[tokio::test]
async fn a_redirect_without_a_target_is_one_transfer_held_or_not() {
    // A 3xx that names nowhere to go — a broken upstream redirect —
    // is the answer, from one transfer, whether the request is held
    // or not: an unheld request is curl's own -L transfer and never
    // enters the hop loop, and a held one has no target to hop to.
    use wiremock::matchers::method;
    let Some(curl) =
        CurlImpersonateFetch::resolve(None, &std::env::var("PATH").unwrap_or_default())
    else {
        eprintln!("no curl on PATH; skipping");
        return;
    };
    for held in [false, true] {
        let server = wiremock::MockServer::start().await;
        wiremock::Mock::given(method("GET"))
            .respond_with(wiremock::ResponseTemplate::new(302))
            .mount(&server)
            .await;
        let req = FetchRequest::get(format!("{}/broken", server.uri()));
        let req = if held { req.held_to_origin() } else { req };
        let resp = curl.fetch(&req).await.expect("the redirect is the answer");
        assert_eq!(resp.status, 302, "held={held}");
        assert_eq!(resp.url, format!("{}/broken", server.uri()), "held={held}");
        let asked = server.received_requests().await.expect("recorded").len();
        assert_eq!(asked, 1, "held={held}: one transfer");
    }
}

// ── trust anchors ───────────────────────────────────────────────────

/// A fresh Windows install ships a minimal root store and fetches the
/// rest on demand, only when Windows' own crypto stack builds a chain.
/// The BoringSSL child never asks, so the native store alone leaves
/// every host whose root nobody on the machine has used yet failing
/// with curl exit 60. The bundled Mozilla set closes that; the native
/// store stays on beside it for the roots only the machine has — an
/// enterprise's inspection proxy, a root policy installed.
#[test]
fn the_trust_flags_carry_the_native_store_and_the_bundle_together() {
    assert_eq!(
        trust_args(true, true),
        vec!["--ca-native", "--cacert", CA_BUNDLE_FILE]
    );
    assert_eq!(trust_args(true, false), vec!["--ca-native"]);
    assert_eq!(trust_args(false, true), vec!["--cacert", CA_BUNDLE_FILE]);
    assert!(trust_args(false, false).is_empty());
}

/// The argv without a bundle is the one every build sent before the
/// bundle existed: the platform's native-store flag where it has one,
/// and nothing else.
#[test]
fn without_a_bundle_the_argv_is_the_platforms_existing_one() {
    let req = FetchRequest::get("https://provider.example/anime/x");
    assert_eq!(
        fetch_args_trusting(&req, Some("chrome136"), &trust_args(cfg!(windows), false)),
        fetch_args(&req, Some("chrome136"))
    );
}

#[cfg(unix)]
#[test]
fn a_bundle_beside_the_bundled_transport_is_read_where_the_platform_reads_one() {
    let bundled = tempfile::tempdir().expect("tmp");
    stage_exe(bundled.path(), "curl-impersonate");
    std::fs::write(
        bundled.path().join(CA_BUNDLE_FILE),
        "-----BEGIN CERTIFICATE-----\n",
    )
    .expect("write bundle");
    let fetch = CurlImpersonateFetch::resolve_with(Some(bundled.path()), "", &[""], true)
        .expect("resolved");
    assert_eq!(fetch.ca_bundle_dir(), Some(bundled.path()));

    // A platform whose transport finds its own store never reads one,
    // even when a file of that name happens to sit there.
    let fetch = CurlImpersonateFetch::resolve_with(Some(bundled.path()), "", &[""], false)
        .expect("resolved");
    assert_eq!(fetch.ca_bundle_dir(), None);
}

#[cfg(unix)]
#[test]
fn no_bundle_is_read_when_none_was_staged() {
    let bundled = tempfile::tempdir().expect("tmp");
    stage_exe(bundled.path(), "curl-impersonate");
    let fetch = CurlImpersonateFetch::resolve_with(Some(bundled.path()), "", &[""], true)
        .expect("resolved");
    assert_eq!(fetch.ca_bundle_dir(), None);
}

/// The bundle belongs to the transport the package staged. A curl
/// found on PATH is the system's, with its own trust configuration —
/// a Schannel curl.exe given `--cacert` would verify against that file
/// alone — so it is spawned as it always was.
#[cfg(unix)]
#[test]
fn a_transport_found_on_path_reads_no_bundle() {
    let bundled = tempfile::tempdir().expect("tmp");
    let on_path = tempfile::tempdir().expect("tmp");
    std::fs::write(bundled.path().join(CA_BUNDLE_FILE), "pem").expect("write bundle");
    stage_exe(on_path.path(), "curl");
    let path_env = on_path.path().display().to_string();
    let fetch = CurlImpersonateFetch::resolve_with(Some(bundled.path()), &path_env, &[""], true)
        .expect("resolved");
    assert!(fetch.exe().starts_with(on_path.path()));
    assert_eq!(fetch.ca_bundle_dir(), None);
}

/// The bundle is named relative to the child's working directory, and
/// the child runs in the bundled directory. BoringSSL opens the file
/// through the C runtime's narrow `fopen`, which on Windows reads the
/// path in the ANSI code page — an install under a user profile whose
/// name falls outside it would never open an absolute path. The
/// process's working directory is set through the wide API instead,
/// and the relative name is plain ASCII.
#[cfg(unix)]
#[tokio::test]
async fn the_child_finds_the_bundle_it_is_handed() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().expect("tmp");
    let p = dir.path().join("curl-impersonate");
    // Reports the --cacert operand and whether it opens from where the
    // child stands, then answers like curl.
    std::fs::write(
        &p,
        "#!/bin/sh\nwhile [ $# -gt 0 ]; do\n  if [ \"$1\" = --cacert ]; then ca=$2; fi\n  shift\ndone\nif [ -f \"$ca\" ]; then printf 'found %s\\n200' \"$ca\"; else printf 'missing %s\\n200' \"$ca\"; fi\n",
    )
    .expect("write stub");
    let mut perms = std::fs::metadata(&p).expect("meta").permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(&p, perms).expect("chmod");
    std::fs::write(dir.path().join(CA_BUNDLE_FILE), "pem").expect("write bundle");
    let fetch = CurlImpersonateFetch::resolve_with(Some(dir.path()), "", &[""], true)
        .expect("resolve stub");
    let resp = fetch.get("https://example.test/x").await.expect("get");
    assert_eq!(resp.body, format!("found {CA_BUNDLE_FILE}"));
}

/// The platform default the production resolver uses: the Windows
/// package's transport reads the bundle staged beside it.
#[cfg(windows)]
#[test]
fn the_windows_resolver_reads_the_bundle_beside_the_bundled_transport() {
    let bundled = tempfile::tempdir().expect("tmp");
    std::fs::write(bundled.path().join("curl-impersonate.exe"), "MZ").expect("write stub");
    std::fs::write(bundled.path().join(CA_BUNDLE_FILE), "pem").expect("write bundle");
    let fetch = CurlImpersonateFetch::resolve(Some(bundled.path()), "").expect("resolved");
    assert_eq!(fetch.ca_bundle_dir(), Some(bundled.path()));
}

/// Elsewhere the transport reads the distribution's store, and a file
/// of that name in the bundled directory changes nothing: on Linux a
/// `--cacert` would replace the distribution's bundle, not add to it.
#[cfg(unix)]
#[test]
fn other_platforms_resolve_no_bundle_whatever_sits_beside_the_transport() {
    let bundled = tempfile::tempdir().expect("tmp");
    stage_exe(bundled.path(), "curl-impersonate");
    std::fs::write(bundled.path().join(CA_BUNDLE_FILE), "pem").expect("write bundle");
    let fetch = CurlImpersonateFetch::resolve(Some(bundled.path()), "").expect("resolved");
    assert_eq!(fetch.ca_bundle_dir(), None);
}
