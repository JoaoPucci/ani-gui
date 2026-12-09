//! A quit stops the tools a running download spawned.
//!
//! The downloader runs yt-dlp or ffmpeg in a process group of its own,
//! so that cancelling a download can take the tool's whole tree down.
//! The same group is why a quit cannot reach it from outside: Electron
//! signals the backend's group, and the tool is not in it. Only the
//! backend can stop its tools, so it has to treat the signal as a
//! request and wind down — which drops the download and runs the guard
//! that kills the tool's group — rather than die on it.
//!
//! The backend here is the real binary, and the download a real one up
//! to the tool: stand-ins beside the binary answer for the provider's
//! transport and for yt-dlp, the way the packages' bundled directory
//! outranks anything installed.
//!
//! Unix only. The signals are, and so are the stand-ins: shell
//! scripts, where Windows runs only what it finds as an `.exe`. A
//! quit there needs no test of this kind — it runs `taskkill /F /T`
//! against the backend, which walks the tree by parent pid and ends
//! the tools itself. A parent that dies does depend on the backend's
//! wind-down on Windows too, and nothing there exercises it with a
//! tool to stop; `docs/deferred-work.md` records that.

#![cfg(unix)]

mod common;

use std::io::Write;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::Command;
use std::time::{Duration, Instant};

/// The provider's transport: answers every step of hianime's resolve
/// walk from the script — the search page, the show's entry page
/// (whose genres an undated pick reads), the episode list, the server
/// list, the embed page carrying the player's payload, and the master
/// — in the `<body>\n<status> <url>` shape the real one prints.
/// The URL is curl's operand, the last argument. The payload names
/// `master`, which the download also reads itself, past the transport,
/// for the audio its tool starts on.
fn transport(master: &str) -> String {
    use base64::Engine as _;
    let b64 = |bytes: &[u8]| base64::engine::general_purpose::STANDARD.encode(bytes);
    let embed = "https://stand-in.invalid/stream/1/1001/sub";
    // The embed page's payload, XOR'd under the site's key and
    // base64'd, as the site's own pages carry it.
    let payload = serde_json::json!({ "src": master, "subtitles": [] }).to_string();
    let payload = payload.as_bytes();
    let key = b"otaku-embed-v1";
    let xored: Vec<u8> = payload
        .iter()
        .zip(key.iter().cycle())
        .map(|(b, k)| b ^ k)
        .collect();
    let search = r#"<div class="film_list-wrap"><div class="flw-item"><div class="film-detail"><h3 class="film-name"><a href="https://stand-in.invalid/test-show-1" title="test" class="dynamic-name">test</a></h3><div class="fd-infor"><span class="fdi-item">TV</span></div></div></div></div><div id="main-sidebar"></div>"#;
    let entry = r#"<div class="item item-list"><span class="item-head">Genres:</span><a href="/genres/drama" title="Drama">Drama</a></div>"#;
    let list = r#"{"status":true,"html":"<a class=\"ep-item\" data-number=\"1\" data-id=\"1001\"></a><a class=\"ep-item\" data-number=\"2\" data-id=\"1002\"></a>"}"#;
    let servers = format!(
        r#"{{"status":true,"html":"<div class=\"server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"{}\"></div>"}}"#,
        b64(embed.as_bytes())
    );
    let page = format!(
        r#"<html><body><script>window.__P="{}"</script></body></html>"#,
        b64(&xored)
    );
    format!(
        r##"#!/bin/sh
for url in "$@"; do :; done
case "$url" in
  */search\?keyword=*) body='{search}' ;;
  */test-show-1) body='{entry}' ;;
  */api/theme/episode/list/1) body='{list}' ;;
  */api/theme/episode/servers\?episodeId=*) body='{servers}' ;;
  */stream/1/1001/sub) body='{page}' ;;
  */master.m3u8) body='#EXTM3U' ;;
  *) printf 'not found\n404 %s' "$url"; exit 0 ;;
esac
printf '%s\n200 %s' "$body" "$url"
"##
    )
}

/// yt-dlp: a tool with a helper of its own, both of which outlive
/// anything that does not kill the group. Each leaves its pid beside
/// the stand-ins' directory.
const TOOL: &str = r#"#!/bin/sh
here="$(dirname "$0")/.."
sleep 300 &
echo "$!" > "$here/helper.pid.tmp" && mv "$here/helper.pid.tmp" "$here/helper.pid"
echo "$$" > "$here/tool.pid.tmp" && mv "$here/tool.pid.tmp" "$here/tool.pid"
wait
"#;

fn stage(path: &Path, script: &str) {
    std::fs::write(path, script).expect("write stand-in");
    let mut perms = std::fs::metadata(path).expect("meta").permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(path, perms).expect("chmod");
}

/// Whether `pid` is a process still running. Asked of `ps` for its
/// state rather than of `kill -0`, which also answers yes for a
/// process that has died and not been reaped — and where nothing reaps
/// orphans, a container with no init, a killed tool would stay "alive"
/// that way for good.
fn alive(pid: u32) -> bool {
    let Ok(out) = Command::new("ps")
        .args(["-o", "stat=", "-p", &pid.to_string()])
        .stderr(std::process::Stdio::null())
        .output()
    else {
        return false;
    };
    let state = String::from_utf8_lossy(&out.stdout);
    let state = state.trim();
    !state.is_empty() && !state.starts_with('Z')
}

/// `path` as it can go into a query string: everything but the
/// unreserved characters percent-encoded, so a checkout under a
/// directory with a space or an ampersand in its name still makes one
/// well-formed request.
fn query_value(path: &Path) -> String {
    let mut out = String::new();
    for byte in path.to_string_lossy().bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~/".contains(&byte) {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// Kill a tool's whole process group, for cleaning up after a test.
fn kill_group(leader: u32) {
    let _ = Command::new("kill")
        .args(["-9", "--", &format!("-{leader}")])
        .stderr(std::process::Stdio::null())
        .status();
}

/// The pid a stand-in wrote to `file`, once it has.
fn pid_from(file: &Path, wait: Duration) -> Option<u32> {
    let deadline = Instant::now() + wait;
    while Instant::now() < deadline {
        if let Some(pid) = std::fs::read_to_string(file)
            .ok()
            .and_then(|s| s.trim().parse().ok())
        {
            return Some(pid);
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    None
}

fn gone_within(pids: &[u32], wait: Duration) -> bool {
    let deadline = Instant::now() + wait;
    while Instant::now() < deadline {
        if pids.iter().all(|pid| !alive(*pid)) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    false
}

/// Whether this test process ignores signal `number`, which a backend
/// it starts then inherits — and, on Linux, rightly goes on ignoring.
/// A test run under `nohup`, or in the background of a script, is in
/// that position, and a test that sends such a signal expecting a stop
/// would fail for the environment's reason rather than the code's.
#[cfg(target_os = "linux")]
fn ignored_here(number: u32) -> bool {
    std::fs::read_to_string("/proc/self/status")
        .ok()
        .and_then(|status| {
            let mask = status
                .lines()
                .find_map(|line| line.strip_prefix("SigIgn:"))?;
            u64::from_str_radix(mask.trim(), 16).ok()
        })
        .is_some_and(|mask| mask & (1 << (number - 1)) != 0)
}

/// Elsewhere the backend cannot tell either, and handles the signal
/// whatever it inherited.
#[cfg(not(target_os = "linux"))]
fn ignored_here(_number: u32) -> bool {
    false
}

const SIGHUP: u32 = 1;
const SIGINT: u32 = 2;
const SIGTERM: u32 = 15;

fn signal(name: &str, pid: u32) {
    let sent = Command::new("kill")
        .args([name, &pid.to_string()])
        .status()
        .expect("kill");
    assert!(sent.success(), "kill {name} {pid}");
}

/// The master the download reads for its audio, served on loopback:
/// on a stream host's name the read would leave this machine.
struct Master {
    /// Declared before the runtime it was started on, so it is dropped
    /// first.
    server: wiremock::MockServer,
    _runtime: tokio::runtime::Runtime,
}

impl Master {
    fn serve() -> Self {
        let runtime = tokio::runtime::Runtime::new().expect("runtime");
        let server = runtime.block_on(async {
            let server = wiremock::MockServer::start().await;
            wiremock::Mock::given(wiremock::matchers::method("GET"))
                .and(wiremock::matchers::path("/op/master.m3u8"))
                .respond_with(wiremock::ResponseTemplate::new(200).set_body_string("#EXTM3U\n"))
                .mount(&server)
                .await;
            server
        });
        Self {
            server,
            _runtime: runtime,
        }
    }

    fn url(&self) -> String {
        format!("{}/op/master.m3u8", self.server.uri())
    }
}

/// A backend with a download running, up to the point where the tool
/// and its helper are both alive.
struct Downloading {
    /// Holds the stand-ins and everything the backend writes; kept
    /// for as long as the download is.
    _dir: tempfile::TempDir,
    /// Serves the master for as long as the download may read it.
    _master: Master,
    backend: common::Backend,
    /// The backend's output, until a test stops reading it.
    output: Option<std::io::BufReader<std::process::ChildStdout>>,
    /// The download's stream. Open for as long as this is held — the
    /// harder case, a client that never hangs up.
    _stream: std::net::TcpStream,
    tool: u32,
    helper: u32,
}

impl Downloading {
    /// Whether the tool and its helper are gone within `wait`; then
    /// leave nothing behind whatever the answer.
    fn tools_gone_within(&mut self, wait: Duration) -> bool {
        let gone = gone_within(&[self.tool, self.helper], wait);
        // Only if they are still there: once gone, the pid may be
        // someone else's.
        if !gone {
            kill_group(self.tool);
        }
        let _ = self.backend.child.kill();
        let _ = self.backend.child.wait();
        gone
    }
}

fn start_a_download() -> Downloading {
    // Under the target directory rather than the system's temporary
    // one: the backend is hard-linked in, which needs one filesystem.
    let dir = tempfile::tempdir_in(env!("CARGO_TARGET_TMPDIR")).expect("tempdir");
    let root = dir.path();
    // The backend looks for its bundled tools in `bin/` beside its own
    // executable, so a private name for the executable gives this test
    // a bundled directory of its own.
    let exe = root.join("ani-gui-backend");
    let built = env!("CARGO_BIN_EXE_ani-gui-backend");
    if std::fs::hard_link(built, &exe).is_err() {
        std::fs::copy(built, &exe).expect("copy backend");
    }
    let bin = root.join("bin");
    std::fs::create_dir(&bin).expect("mkdir bin");
    let master = Master::serve();
    stage(&bin.join("curl_firefox135"), &transport(&master.url()));
    stage(&bin.join("yt-dlp"), TOOL);

    // Standard error is a pipe nobody reads, like standard output
    // once a test lets go of it: what a parent that died leaves.
    let (unread, stderr) = std::io::pipe().expect("pipe");
    drop(unread);
    let mut cmd = common::command(&exe, root);
    cmd.env("ANI_GUI_PARENT_STDIN", "1").stderr(stderr);
    let (mut backend, output) = common::start_keeping_output(cmd);

    let authority = backend
        .api_base
        .strip_prefix("http://")
        .expect("an http origin")
        .to_string();
    let mut stream = std::net::TcpStream::connect(&authority).expect("connect");
    let downloads = root.join("downloads");
    write!(
        stream,
        "GET /api/download/stream?title=test&episode=1&mode=sub&quality=best&episode_count=2&download_dir={} HTTP/1.1\r\nHost: {authority}\r\nAccept: text/event-stream\r\nx-ani-gui-internal-secret: {}\r\n\r\n",
        query_value(&downloads),
        backend.secret
    )
    .expect("request");

    let tool = pid_from(&root.join("tool.pid"), Duration::from_secs(60));
    let helper = pid_from(&root.join("helper.pid"), Duration::from_secs(5));
    let (Some(tool), Some(helper)) = (tool, helper) else {
        // Killing the backend skips its guards, so a tool that did
        // start is this test's to clean up.
        if let Some(tool) = tool {
            kill_group(tool);
        }
        let _ = backend.child.kill();
        let _ = backend.child.wait();
        panic!("the download never reached its tool: tool={tool:?} helper={helper:?}");
    };
    assert!(alive(tool) && alive(helper), "the tool and its helper run");
    Downloading {
        _dir: dir,
        _master: master,
        backend,
        output: Some(output),
        _stream: stream,
        tool,
        helper,
    }
}

#[test]
fn a_terminate_signal_stops_the_tools_a_running_download_spawned() {
    if ignored_here(SIGTERM) {
        eprintln!("skipped: SIGTERM is ignored in this environment");
        return;
    }
    let mut download = start_a_download();

    // What a quit delivers. To the backend alone: the tool's group is
    // its own, so the signal Electron sends the backend's group never
    // reaches it.
    signal("-TERM", download.backend.child.id());

    let status = common::exited_within(&mut download.backend.child, Duration::from_secs(20));
    let stopped = download.tools_gone_within(Duration::from_secs(5));
    let status = status.expect("the backend exits once it is asked to stop");
    assert!(stopped, "the tool and its helper are gone with the backend");
    assert!(
        status.success(),
        "a requested stop is a clean exit: {status:?}"
    );
}

/// The other way a backend loses its app: the parent dies — a crash, a
/// kill — and never gets to send anything. The parent watch has to
/// reach the same wind-down, with every pipe to the parent gone, the
/// backend's own output among them.
#[test]
fn a_parent_that_dies_stops_the_tools_a_running_download_spawned() {
    let mut download = start_a_download();

    // Everything the parent held, at once: the reader of the backend's
    // output and the pipe the backend watches.
    drop(download.output.take());
    drop(download.backend.child.stdin.take());

    let status = common::exited_within(&mut download.backend.child, Duration::from_secs(20));
    let stopped = download.tools_gone_within(Duration::from_secs(5));
    let status = status.expect("the backend exits once its parent is gone");
    assert!(stopped, "the tool and its helper are gone with the backend");
    assert!(
        status.success(),
        "a parent gone is a clean exit: {status:?}"
    );
}

/// The signals a backend run by hand meets — Ctrl+C, and its terminal
/// closing — end it the same way, for the same reason: a tool it
/// started is in a group of its own and neither signal reaches it.
#[test]
fn an_interrupt_or_a_hangup_is_a_request_to_stop_as_well() {
    let home = tempfile::tempdir().expect("tempdir");
    for (name, number) in [("-INT", SIGINT), ("-HUP", SIGHUP)] {
        if ignored_here(number) {
            eprintln!("skipped {name}: ignored in this environment");
            continue;
        }
        let mut backend = common::start(common::command(
            Path::new(env!("CARGO_BIN_EXE_ani-gui-backend")),
            home.path(),
        ));
        signal(name, backend.child.id());
        let status = common::exited_within(&mut backend.child, Duration::from_secs(10));
        let _ = backend.child.kill();
        let _ = backend.child.wait();
        let status = status.expect("the backend exits once it is asked to stop");
        assert!(
            status.success(),
            "{name} is a request the backend honours, not what kills it: {status:?}"
        );
    }
}

/// A signal the backend was started ignoring stays ignored. `nohup`
/// does that for a hangup, and a shell with no job control for an
/// interrupt on a background job: either way someone has said the
/// process is to outlive that signal, and the backend's handler must
/// not take it back as a request to stop.
///
/// Linux only: it is where the backend can read what it was started
/// ignoring.
#[cfg(target_os = "linux")]
#[test]
fn a_signal_the_backend_was_started_ignoring_stays_ignored() {
    let home = tempfile::tempdir().expect("tempdir");
    // Ignore, then exec: the ignore survives the exec and the pid is
    // the backend's.
    let mut cmd = common::command(Path::new("sh"), home.path());
    cmd.args([
        "-c",
        r#"trap '' HUP INT; exec "$0""#,
        env!("CARGO_BIN_EXE_ani-gui-backend"),
    ]);
    let mut backend = common::start(cmd);

    for name in ["-HUP", "-INT"] {
        signal(name, backend.child.id());
        let status = common::exited_within(&mut backend.child, Duration::from_millis(1_500));
        if status.is_some() {
            panic!("{name} was ignored when the backend started and stopped it anyway: {status:?}");
        }
    }

    // It is still the backend's to stop when asked by a signal nobody
    // told it to ignore.
    if ignored_here(SIGTERM) {
        eprintln!("the stop by SIGTERM was skipped: ignored in this environment");
        let _ = backend.child.kill();
        let _ = backend.child.wait();
        return;
    }
    signal("-TERM", backend.child.id());
    let status = common::exited_within(&mut backend.child, Duration::from_secs(10));
    let _ = backend.child.kill();
    let _ = backend.child.wait();
    let status = status.expect("the backend exits once it is asked to stop");
    assert!(
        status.success(),
        "a requested stop is a clean exit: {status:?}"
    );
}
