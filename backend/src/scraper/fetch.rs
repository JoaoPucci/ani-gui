//! The impersonating transport every provider client fetches through:
//! a curl-impersonate binary spawned per request, resolved from the
//! bundled-binary directory before PATH. Split from the clients so the
//! transport is one thing and each provider's parsers are another.

use std::path::{Path, PathBuf};

use crate::error::{AniError, Result};

/// The user agent ani-cli 5.0 sends; the interstitial keys on TLS
/// fingerprint first but the agent rides along for parity.
pub const IMPERSONATE_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

/// One transport candidate: the executable name the resolver hunts,
/// and the impersonation target that name needs passed to it.
///
/// Upstream's per-browser entries are wrapper scripts that spell a
/// fingerprint out in their own flags, so a wrapper needs no target —
/// its name *is* the choice. The patched binary underneath them
/// carries no fingerprint by default and takes `--impersonate
/// <target>` instead. That distinction is the whole reason this is a
/// struct rather than a name: Windows ships those wrappers as `.bat`
/// files, which the resolver deliberately will not name (see
/// `fetch::EXE_SUFFIXES`), leaving the bare binary as the only
/// impersonating transport it can spawn there.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TransportCandidate {
    /// Executable name, before the platform's suffix table widens it.
    pub name: &'static str,
    /// Target to pass as `--impersonate`, when the binary needs one.
    pub impersonate: Option<&'static str>,
}

/// curl binaries in preference order — ani-cli 5.0's failover list,
/// with the bare impersonate build inserted ahead of the plain-curl
/// tail. Impersonate builds come first; the tail exists so the
/// resolver can still name an executable on hosts without them, where
/// the interstitial then surfaces as a typed upstream error rather
/// than a missing-binary one.
///
/// The wrappers stay ahead of the bare binary so the packages that
/// stage them keep resolving exactly what they resolved before.
pub const CURL_FAILOVER: &[TransportCandidate] = &[
    TransportCandidate {
        name: "curl_firefox135",
        impersonate: None,
    },
    TransportCandidate {
        name: "curl_chrome136",
        impersonate: None,
    },
    TransportCandidate {
        name: "curl_chrome116",
        impersonate: None,
    },
    TransportCandidate {
        name: "curl_ff117",
        impersonate: None,
    },
    TransportCandidate {
        name: "curl-impersonate",
        impersonate: Some("chrome136"),
    },
    TransportCandidate {
        name: "curl",
        impersonate: None,
    },
];

/// A fetched response: enough for the client to tell content from a
/// challenge page without transport details leaking upward.
#[derive(Debug, Clone)]
pub struct FetchResponse {
    /// HTTP status of the final response after redirects — for a
    /// request held to its origin, of the redirect off it that was not
    /// followed, when that is where it ended.
    pub status: u16,
    /// Response body, lossily decoded.
    pub body: String,
    /// The URL the response came from: the last one fetched after
    /// every redirect the transport followed, and the request's own
    /// when nothing redirected. The production transport follows
    /// redirects (`-L`) — a request held to its origin
    /// ([`FetchRequest::held_to_origin`]) only those that stay on it,
    /// and one that leaves comes back from the URL that answered with
    /// it — so a page can arrive from a host other than
    /// the one asked for, and anything a caller keys on the serving
    /// host — the origin a CDN checks as `Referer`, a rule about
    /// which hosts it can read — belongs on this rather than on the
    /// request.
    pub url: String,
}

/// One request to the transport: the URL plus the headers the
/// provider needs on it, in order. A provider's endpoints can demand
/// what the site itself does not — an AJAX listing that answers only
/// to `X-Requested-With`, an embed page that checks its `Referer` —
/// and the provider is the one that knows.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FetchRequest {
    /// The URL to GET.
    pub url: String,
    /// `(name, value)` pairs, sent in this order.
    pub headers: Vec<(String, String)>,
    /// Follow a redirect only while it stays on the request's own
    /// origin ([`Self::held_to_origin`]). Off, every redirect is
    /// followed wherever it goes.
    pub held_to_origin: bool,
}

impl FetchRequest {
    /// A headerless GET of `url`.
    pub fn get(url: impl Into<String>) -> Self {
        Self {
            url: url.into(),
            headers: Vec::new(),
            held_to_origin: false,
        }
    }

    /// The same request, following a redirect only while it stays on
    /// the request's own origin. A redirect anywhere else is not
    /// followed: the site it names never receives the request, and the
    /// response is the redirect itself — its 3xx status, from the URL
    /// that answered with it — for the caller to refuse.
    #[must_use]
    pub fn held_to_origin(mut self) -> Self {
        self.held_to_origin = true;
        self
    }

    /// The same request with `name: value` appended to its headers.
    #[must_use]
    pub fn header(mut self, name: impl Into<String>, value: impl Into<String>) -> Self {
        self.headers.push((name.into(), value.into()));
        self
    }
}

/// Transport seam. Implemented by the curl-impersonate subprocess in
/// production and by fixture-backed fakes in tests. `fetch` is the
/// one primitive; `get` is the headerless convenience over it.
#[async_trait::async_trait]
pub trait Fetch: Send + Sync {
    /// Perform `req` and return status + body.
    ///
    /// # Errors
    /// [`AniError::Network`] on spawn/transport failure,
    /// [`AniError::DnsFailed`] when a host's name did not resolve,
    /// [`AniError::Timeout`] when the request exceeds its deadline.
    async fn fetch(&self, req: &FetchRequest) -> Result<FetchResponse>;

    /// GET `url` with no headers.
    ///
    /// # Errors
    /// As [`Fetch::fetch`].
    async fn get(&self, url: &str) -> Result<FetchResponse> {
        self.fetch(&FetchRequest::get(url)).await
    }

    /// The post-admission start of this transport's most recent
    /// attempt, when the transport tracks one (the gated production
    /// transport does). The walk stamps aggregate failure verdicts
    /// with it so a fetch that began before a concurrent recovery
    /// never reads as post-recovery evidence.
    fn last_attempt_at(&self) -> Option<tokio::time::Instant> {
        None
    }

    /// Whether this transport's latest request is still waiting on
    /// the gate: asked for, and not yet admitted to a host. A walk
    /// that bounds a server's chain reads it when the bound cuts the
    /// chain off, to tell a host that is not answering an admitted
    /// request from a request no host has seen. A transport that
    /// paces nothing never holds a request back, which is what this
    /// default says.
    fn awaiting_admission(&self) -> bool {
        false
    }

    /// Whether this transport's latest request failed before it
    /// reached its host: no connection to the host was made, so the
    /// host never saw the request ([`crate::scraper::unreached`]). The
    /// next request to the same host meets the same failure, which is
    /// what a walk of a site's names reads it for. A request answered
    /// with a redirect reads by the hop that ended it. False for a
    /// request answered, one that failed past the connection, before
    /// any request, and from a transport that cannot tell — what this
    /// default says.
    fn last_attempt_unreached(&self) -> bool {
        false
    }
}

/// Production transport: a curl-impersonate binary spawned per
/// request with the script's own flags.
#[derive(Debug)]
pub struct CurlImpersonateFetch {
    exe: PathBuf,
    /// The matched candidate's target, passed as `--impersonate` when
    /// the resolved binary carries no fingerprint of its own.
    impersonate: Option<&'static str>,
    /// The bundled directory holding [`CA_BUNDLE_FILE`], when this
    /// transport reads one: the child runs there and names the file
    /// relative to it. See [`trust_args`].
    ca_bundle_dir: Option<PathBuf>,
    deadline: std::time::Duration,
    /// Whether the latest request failed before it reached its host
    /// ([`Fetch::last_attempt_unreached`]): cleared as each request
    /// starts, set by the transfer that failed so.
    unreached: std::sync::atomic::AtomicBool,
}

/// A copy is a transport of its own: the same executable and flags,
/// and no latest request yet.
impl Clone for CurlImpersonateFetch {
    fn clone(&self) -> Self {
        Self {
            exe: self.exe.clone(),
            impersonate: self.impersonate,
            ca_bundle_dir: self.ca_bundle_dir.clone(),
            deadline: self.deadline,
            unreached: std::sync::atomic::AtomicBool::new(false),
        }
    }
}

/// Executable-name suffixes the platform's binaries carry. Windows
/// ships `curl.exe` and `curl_chrome136.exe`; the bare name stays
/// first everywhere so a suffixless shim wins where both exist.
/// Deliberately narrower than `PATHEXT`: the resolver hunts real curl
/// executables, and a `.bat`/`.cmd` entry resolved through the wider
/// table would name something the spawn cannot treat as curl.
#[cfg(windows)]
pub(crate) const EXE_SUFFIXES: &[&str] = &["", ".exe"];
#[cfg(not(windows))]
pub(crate) const EXE_SUFFIXES: &[&str] = &[""];

/// Every filename `name` may carry given the platform's suffix table,
/// bare name first.
pub(crate) fn candidate_names(name: &str, suffixes: &[&str]) -> Vec<String> {
    suffixes.iter().map(|s| format!("{name}{s}")).collect()
}

impl CurlImpersonateFetch {
    /// Resolve the transport binary: the whole [`CURL_FAILOVER`] list
    /// is exhausted in `extra_dir` (the bundled-binary directory,
    /// when packaging ships one) before PATH is consulted at all —
    /// any bundled name outranks every system install, since the
    /// bundle is the transport the package validated. Within each
    /// location the script's `dep_ch_failover` name order decides,
    /// widened by the platform's executable suffixes.
    pub fn resolve(extra_dir: Option<&Path>, path_env: &str) -> Option<Self> {
        Self::resolve_with_suffixes(extra_dir, path_env, EXE_SUFFIXES)
    }

    /// [`Self::resolve`] with the suffix table explicit, so the
    /// Windows arm is exercisable from any platform's tests.
    pub(crate) fn resolve_with_suffixes(
        extra_dir: Option<&Path>,
        path_env: &str,
        suffixes: &[&str],
    ) -> Option<Self> {
        Self::resolve_with(extra_dir, path_env, suffixes, READS_CA_BUNDLE)
    }

    /// [`Self::resolve_with_suffixes`] with the platform's bundle
    /// policy explicit too, so the Windows arm is exercisable from any
    /// platform's tests. `reads_bundle` attaches [`CA_BUNDLE_FILE`]
    /// when it sits in `extra_dir` and the transport resolved from
    /// there: the bundle belongs to the transport the package staged,
    /// and a curl found on PATH keeps its own trust configuration.
    pub(crate) fn resolve_with(
        extra_dir: Option<&Path>,
        path_env: &str,
        suffixes: &[&str],
        reads_bundle: bool,
    ) -> Option<Self> {
        if let Some(dir) = extra_dir {
            let ca_bundle_dir =
                (reads_bundle && dir.join(CA_BUNDLE_FILE).is_file()).then(|| dir.to_path_buf());
            for cand in CURL_FAILOVER {
                for file in candidate_names(cand.name, suffixes) {
                    let candidate = dir.join(&file);
                    if is_executable(&candidate) {
                        return Some(Self {
                            exe: candidate,
                            impersonate: cand.impersonate,
                            ca_bundle_dir,
                            deadline: FETCH_TIMEOUT,
                            unreached: std::sync::atomic::AtomicBool::new(false),
                        });
                    }
                }
            }
        }
        for cand in CURL_FAILOVER {
            for file in candidate_names(cand.name, suffixes) {
                for dir in std::env::split_paths(path_env) {
                    let candidate = dir.join(&file);
                    if is_executable(&candidate) {
                        return Some(Self {
                            exe: candidate,
                            impersonate: cand.impersonate,
                            ca_bundle_dir: None,
                            deadline: FETCH_TIMEOUT,
                            unreached: std::sync::atomic::AtomicBool::new(false),
                        });
                    }
                }
            }
        }
        None
    }

    /// The resolved executable, for logging and diagnostics.
    pub fn exe(&self) -> &Path {
        &self.exe
    }

    /// The impersonation target the resolved binary needs passed, if
    /// any. `None` means the executable encodes its own fingerprint.
    pub fn impersonate(&self) -> Option<&'static str> {
        self.impersonate
    }

    /// The directory the child runs in to read [`CA_BUNDLE_FILE`],
    /// when this transport reads one.
    pub fn ca_bundle_dir(&self) -> Option<&Path> {
        self.ca_bundle_dir.as_deref()
    }

    /// Replace the outer deadline — the seam the hang test drives;
    /// production keeps [`FETCH_TIMEOUT`] from resolution. Gated to
    /// the platform that drives it: the hang test stages a shell
    /// stub, so on Windows the seam would be dead code under
    /// -D warnings.
    #[cfg(all(test, unix))]
    pub(crate) fn with_deadline(mut self, deadline: std::time::Duration) -> Self {
        self.deadline = deadline;
        self
    }
}

/// Whether `path` names an executable regular file.
pub(crate) fn is_executable(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(path)
            .map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
            .unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        path.is_file()
    }
}

/// Per-request deadline for the subprocess; slightly above the
/// script's own `--max-time 10` so curl reports its timeout first.
const FETCH_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(20);

/// The script's Darwin cipher pinning (its `ciphers`/`tls13_ciphers`
/// globals, applied by the Darwin arm of its platform case): macOS
/// curl builds negotiate default suites the provider's TLS
/// fingerprinting rejects. Everywhere else the impersonate build's
/// own defaults ARE the fingerprint, so no flags are added.
#[cfg(target_os = "macos")]
const CIPHER_ARGS: &[&str] = &[
    "--ciphers",
    "ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-CHACHA20-POLY1305:ECDHE-RSA-CHACHA20-POLY1305",
    "--tls13-ciphers",
    "TLS_AES_128_GCM_SHA256:TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256",
];
#[cfg(not(target_os = "macos"))]
const CIPHER_ARGS: &[&str] = &[];

/// Windows' impersonate builds link BoringSSL, which carries no
/// default CA bundle path on Windows and does not consult the system
/// certificate store on its own: every TLS verify fails with curl
/// exit 60. `--ca-native` (feature `NativeCA`) turns the Windows store
/// on — and with it any root the machine was given on purpose: an
/// enterprise's inspection proxy, a root policy installed. Elsewhere
/// the builds locate the platform's CA store by default and the flag
/// stays off.
const NATIVE_CA: bool = cfg!(windows);

/// Whether this platform's transport reads the CA bundle the package
/// stages beside it ([`CA_BUNDLE_FILE`]). The native store alone is
/// not enough on Windows: a fresh install carries a minimal root set
/// and downloads the rest on demand, only when Windows' own crypto
/// stack builds a chain. curl copies the store's current contents into
/// BoringSSL and never asks Windows to build one, so a host whose root
/// nobody on the machine has used yet fails to verify. Elsewhere the
/// transport reads the distribution's store and no bundle is staged.
const READS_CA_BUNDLE: bool = cfg!(windows);

/// The file name of the CA bundle the Windows package stages in the
/// bundled-binary directory: curl's extract of Mozilla's root store,
/// pinned in `electron/scripts/fetch-windows-deps.mjs`.
pub const CA_BUNDLE_FILE: &str = "cacert.pem";

/// The trust-anchor flags for the child: the native store, the bundle,
/// or both. curl loads the two additively (its OpenSSL-family backend
/// imports the Windows ROOT and CA stores, then the file), so a chain
/// verifies against either; and once the native store has loaded at
/// least one certificate, a bundle that fails to load is skipped
/// rather than failing the transfer (curl reports it only under
/// `--verbose`).
///
/// The bundle is named relative to the child's working directory,
/// which the spawn sets to the directory holding it. BoringSSL opens
/// the file through the C runtime's narrow `fopen`, which on Windows
/// reads the path in the ANSI code page, so an absolute path under a
/// profile whose name falls outside that page would not open; the
/// working directory is set through the wide API and the relative name
/// is ASCII.
pub(crate) fn trust_args(native: bool, bundle: bool) -> Vec<&'static str> {
    let mut args = Vec::with_capacity(3);
    if native {
        args.push("--ca-native");
    }
    if bundle {
        args.push("--cacert");
        args.push(CA_BUNDLE_FILE);
    }
    args
}

/// `url` reduced to what a failure log may say: scheme, host, and
/// the path with credential-shaped segments elided. The signed
/// stream URLs this transport fetches carry their token in the path
/// and sometimes the query; printing either shares a usable stream
/// link with whoever reads the log.
pub(crate) fn redacted_url(url: &str) -> String {
    // Long enough for every route and slug segment the client
    // builds; the signed stream tokens are 64.
    const SEGMENT_KEEP: usize = 32;
    let Ok(parsed) = url::Url::parse(url) else {
        return "<unparseable url>".into();
    };
    let host = parsed.host_str().unwrap_or("");
    let path = parsed
        .path()
        .split('/')
        .map(|seg| if seg.len() > SEGMENT_KEEP { "…" } else { seg })
        .collect::<Vec<_>>()
        .join("/");
    format!("{}://{host}{path}", parsed.scheme())
}

/// `stderr` with any echo of the request URL replaced by its
/// redaction. curl's error lines can print the failing operand
/// verbatim — signed query and all — which would reopen through the
/// stderr field the leak the url field closes.
pub(crate) fn scrub_stderr(stderr: &str, url: &str) -> String {
    stderr.replace(url, &redacted_url(url))
}

/// The `-w` trailer split back off the child's stdout: the body, the
/// status field and the effective-URL field, in that order.
///
/// The trailer is the last line and only the last line: `-w` opens it
/// with a newline, so whatever the body ended with — a newline of its
/// own, none at all, a line that itself looks like a trailer — the
/// text after the final newline is the trailer. Within it the status
/// comes first and one space separates the two fields, which is
/// unambiguous because an effective URL never carries a space.
///
/// Total by construction: stdout without a newline is read as a
/// trailer and an empty body, exactly as the status-only trailer was
/// read before the URL joined it, and a trailer without a space
/// yields no URL rather than losing the status.
pub(crate) fn split_trailer(text: &str) -> (&str, &str, &str) {
    let (body, trailer) = text.rsplit_once('\n').unwrap_or(("", text));
    let (status, url) = trailer.split_once(' ').unwrap_or((trailer, ""));
    (body, status.trim(), url.trim())
}

/// [`fetch_args_trusting`] for a transport that reads no bundle: the
/// platform's native-store flag where it has one, and nothing else.
#[cfg(test)]
pub(crate) fn fetch_args(req: &FetchRequest, impersonate: Option<&str>) -> Vec<String> {
    fetch_args_trusting(req, impersonate, &trust_args(NATIVE_CA, false))
}

/// The child's argv, without the executable. Pure so the flag set is
/// assertable without spawning anything.
///
/// `-w` appends the status and the effective URL after the body; the
/// last line is split back off ([`split_trailer`]). The flag set began
/// as the retired ani-cli script's own curl invocation, plus the
/// impersonation target when the resolved binary needs one, and the
/// trust-anchor flags ([`trust_args`]) ahead of the trailer format.
pub(crate) fn fetch_args_trusting(
    req: &FetchRequest,
    impersonate: Option<&str>,
    trust: &[&str],
) -> Vec<String> {
    let url = req.url.as_str();
    let mut args: Vec<String> = Vec::with_capacity(12 + 2 * req.headers.len());
    // First, where curl honors it: a user's ~/.curlrc can redirect
    // the output or append transfers, and this code parses the body.
    args.push("-q".into());
    // -S keeps curl's error line on stderr despite -s, so the
    // failure log below has text to capture, not just an exit code.
    //
    // A request held to its origin drops -L: the transport follows its
    // redirects itself, one hop at a time, and only while they stay on
    // the origin ([`crate::scraper::redirect::same_origin_hop`]).
    args.push(if req.held_to_origin { "-sS" } else { "-sSL" }.into());
    // No URL globbing: the client never builds {}/[] sequences, and
    // a stray bracket would otherwise make curl echo the whole
    // operand — signed query included — into the captured stderr.
    args.push("-g".into());
    // Ahead of the header and cipher flags, so a target's own
    // defaults are in place before anything overrides them.
    if let Some(target) = impersonate {
        args.push("--impersonate".into());
        args.push(target.into());
    }
    args.push("-A".into());
    args.push(IMPERSONATE_AGENT.into());
    // The request's own headers, in the provider's order — after the
    // agent so a provider may override it, before the URL operand.
    for (name, value) in &req.headers {
        args.push("-H".into());
        args.push(format!("{name}: {value}"));
    }
    // The impersonated fingerprint advertises the browser's
    // Accept-Encoding (gzip, br, zstd) and the provider answers
    // compressed; without this flag curl hands the raw frame through
    // and the page parsers downstream see bytes, not HTML. The
    // upstream wrapper scripts carry it themselves — the bare build
    // the Windows package stages is the argv's responsibility.
    args.push("--compressed".into());
    args.push("--max-time".into());
    args.push("10".into());
    args.extend(CIPHER_ARGS.iter().map(|s| (*s).to_string()));
    args.extend(trust.iter().map(|s| (*s).to_string()));
    args.push("-w".into());
    // The status and the URL the transfer ended on, the URL last: a
    // status is digits and an effective URL carries no space, so the
    // one space between them splits the trailer back apart whatever
    // either turns out to be.
    //
    // Without -L the URL the transfer ended on is the request's own,
    // and the field carries the redirect's target instead — what a
    // held request's next hop is judged by.
    args.push(
        if req.held_to_origin {
            "\n%{http_code} %{redirect_url}"
        } else {
            "\n%{http_code} %{url_effective}"
        }
        .into(),
    );
    // The URL stays last: curl reads it as the operand, and a flag
    // appended after it would be parsed for the next transfer.
    args.push(url.into());
    args
}

/// How many same-origin redirects a held request follows before the
/// transport gives up on it, as curl's own `-L` would at its limit.
const MAX_SAME_ORIGIN_HOPS: usize = 10;

#[async_trait::async_trait]
impl Fetch for CurlImpersonateFetch {
    /// A held request is fetched a hop at a time: a redirect that
    /// stays on its origin is followed, anything else is the answer.
    /// The hops share the transport's one deadline, so a chain ends
    /// there however many hops it takes; each hop is also bounded by
    /// curl's own `--max-time`, which bounded a whole `-L` chain.
    /// A request that is not held is one transfer, curl's own `-L`
    /// chain, and never enters the hop loop.
    async fn fetch(&self, req: &FetchRequest) -> Result<FetchResponse> {
        self.unreached
            .store(false, std::sync::atomic::Ordering::SeqCst);
        let transfer = async {
            if req.held_to_origin {
                self.follow_on_origin(req).await
            } else {
                self.fetch_once(req).await.map(|(resp, _)| resp)
            }
        };
        tokio::time::timeout(self.deadline, transfer)
            .await
            .unwrap_or(Err(AniError::Timeout))
    }

    fn last_attempt_unreached(&self) -> bool {
        self.unreached.load(std::sync::atomic::Ordering::SeqCst)
    }
}

impl CurlImpersonateFetch {
    /// Each hop of `req`, while a redirect stays on its origin.
    async fn follow_on_origin(&self, req: &FetchRequest) -> Result<FetchResponse> {
        let mut hop = req.clone();
        for _ in 0..=MAX_SAME_ORIGIN_HOPS {
            let (resp, target) = self.fetch_once(&hop).await?;
            match crate::scraper::redirect::same_origin_hop(
                &hop.url,
                resp.status,
                target.as_deref(),
            ) {
                Some(next) => hop.url = next,
                None => return Ok(resp),
            }
        }
        tracing::debug!(url = %redacted_url(&req.url), "too many same-origin redirects");
        Err(AniError::Network)
    }
}

impl CurlImpersonateFetch {
    /// One transfer: the response, and for a held request the target
    /// of the redirect it answered with, if it did.
    async fn fetch_once(&self, req: &FetchRequest) -> Result<(FetchResponse, Option<String>)> {
        let url = req.url.as_str();
        // Timed so a debug run shows what each leg of the resolve
        // walk costs — the number the resolution cache's TTL-versus-
        // re-resolve decision needs, and the first thing to read
        // when the provider has a slow day.
        let started = std::time::Instant::now();
        let mut cmd = tokio::process::Command::new(&self.exe);
        // §5's subprocess environment: nothing the child prints may
        // depend on the terminal that launched the backend.
        let trust = trust_args(NATIVE_CA, self.ca_bundle_dir.is_some());
        cmd.env("TERM", "dumb")
            .env("NO_COLOR", "1")
            .args(fetch_args_trusting(req, self.impersonate, &trust))
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            // §5's subprocess rule: when the deadline drops the
            // output() future, the child goes with it instead of
            // surviving as an orphan for its full hang.
            .kill_on_drop(true);
        // Where the bundle's relative name resolves (see `trust_args`).
        if let Some(dir) = &self.ca_bundle_dir {
            cmd.current_dir(dir);
        }
        // ETXTBSY is transient by construction — a fork elsewhere in
        // the process still holds the executable's write fd (the auto
        // -updater re-staging a binary; the test suite staging stubs)
        // — so a bounded retry outlives the writer where an immediate
        // Network error would report weather as a typed failure.
        let mut busy_retries = 0u32;
        let output = loop {
            match tokio::time::timeout(self.deadline, cmd.output()).await {
                Err(_) => return Err(AniError::Timeout),
                Ok(Ok(out)) => break out,
                Ok(Err(e))
                    if e.kind() == std::io::ErrorKind::ExecutableFileBusy && busy_retries < 10 =>
                {
                    busy_retries += 1;
                    // Busy: say so to a test holding it, which can then
                    // let it go knowing the retry is what it tests.
                    #[cfg(test)]
                    crate::held::queued(&self.exe.display().to_string());
                    tokio::time::sleep(std::time::Duration::from_millis(30)).await;
                }
                Ok(Err(e)) => {
                    tracing::debug!(url = %redacted_url(url), exe = %self.exe.display(), error = %e, "transport spawn failed");
                    // The request went nowhere, and the next one, through
                    // the same executable, goes nowhere either.
                    self.unreached
                        .store(true, std::sync::atomic::Ordering::SeqCst);
                    return Err(AniError::Network);
                }
            }
        };
        // The -w trailer reports the last HTTP status even when the
        // transfer then failed, so a nonzero exit means the body is
        // not to be trusted whatever the trailer parses to.
        //
        // A host whose name did not resolve keeps that name
        // ([`crate::scraper::dns_failure`]); every other exit is the
        // transport failing.
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            tracing::debug!(
                url = %redacted_url(url),
                exe = %self.exe.display(),
                code = ?output.status.code(),
                stderr = %scrub_stderr(&stderr, url),
                "transport child failed"
            );
            self.unreached.store(
                crate::scraper::unreached::never_reached(output.status.code(), &stderr),
                std::sync::atomic::Ordering::SeqCst,
            );
            return Err(crate::scraper::dns_failure::curl_failure(
                output.status.code(),
                &stderr,
                url,
            ));
        }
        let text = String::from_utf8_lossy(&output.stdout);
        let (body, status_field, url_field) = split_trailer(&text);
        let status: u16 = status_field.parse().map_err(|_| {
            tracing::debug!(url = %redacted_url(url), status_line = %status_field, "transport trailer unparseable");
            AniError::Network
        })?;
        if status == 0 {
            // curl writes 000 when the transfer itself failed.
            tracing::debug!(url = %redacted_url(url), stderr = %scrub_stderr(&String::from_utf8_lossy(&output.stderr), url), "transport reported 000");
            return Err(AniError::Network);
        }
        tracing::debug!(
            url = %redacted_url(url),
            status,
            ms = started.elapsed().as_millis(),
            bytes = body.len(),
            "transport fetch"
        );
        // A held request's field is the redirect's target, and the
        // response came from the URL asked. Otherwise it is the URL
        // the transfer ended on; a transport that reported none ended
        // on the one it was given — nothing redirected that this code
        // can see, and the request's URL is the honest answer.
        let (landed, target) = if req.held_to_origin {
            (url, Some(url_field).filter(|t| !t.is_empty()))
        } else if url_field.is_empty() {
            (url, None)
        } else {
            (url_field, None)
        };
        Ok((
            FetchResponse {
                status,
                body: body.to_string(),
                url: landed.to_string(),
            },
            target.map(str::to_string),
        ))
    }
}

#[cfg(test)]
#[path = "fetch_test.rs"]
mod tests;

#[cfg(test)]
#[path = "fetch_prop_test.rs"]
mod fetch_prop_tests;

#[cfg(test)]
#[path = "fetch_reach_test.rs"]
mod reach_tests;
