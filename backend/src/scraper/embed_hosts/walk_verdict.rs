//! What the walk makes of the failures it met — which one is kept,
//! where the chain stood, and the verdict a client answers — split
//! from the walk so each file stays inside the complexity ratchet's
//! per-file bar.

use crate::error::AniError;

use super::super::servers::readable;

/// The failure to keep when two of an episode's hosts failed, by
/// what the walk and the breaker make of it: a rate limit outranks
/// everything, since it alone opens the advertised pause at once; a
/// block — a refusal-shaped status or a server error — outranks a
/// page the client could not read, since the block speaks for the
/// provider, the breaker must hear it, and the resolver's walk of
/// a show's aliases stops on it, while a parse failure is transient
/// to that walk; a parse
/// failure outranks a dropped connection or a timeout, since it says
/// the client no longer reads the host; and those outrank an
/// answered status, since a server never heard from may carry the
/// stream and the transport failure is what moves the walk on,
/// while an answered status is that host's own dead end; between
/// two of a rank the one seen first stays.
pub(crate) fn weightier<T>(kept: (AniError, T), next: (AniError, T)) -> (AniError, T) {
    if weather_rank(&next.0) > weather_rank(&kept.0) {
        next
    } else {
        kept
    }
}

/// What a page without the payload marker says about its host: a
/// host the client reads ([`readable`]) has changed shape under
/// the client, which is a parse failure naming the host, ranked like
/// any other; a host the client never read says nothing, and the
/// walk steps over it.
///
/// `served_by` is the URL the page came from, not the one the listing
/// named: a listing URL that redirects lands on another host, and it
/// is the host that answered — the one whose markup is in hand — the
/// client either reads or does not.
pub(crate) fn payload_missing_verdict(label: &str, served_by: &str) -> Option<AniError> {
    if !readable(served_by) {
        return None;
    }
    let host = host_of(served_by);
    Some(AniError::ParseFailed {
        detail: format!("{label} embed page on {host}: the payload marker is missing"),
    })
}

/// Where an episode's chain stood when it failed: the step, and the
/// host it was asking — or that answered — at that step. What a
/// failure that ends the walk is named for ([`stream_server_verdict`]),
/// so the log can say which host failed where.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Site {
    /// `servers` (a catalogue's own listing of the episode's servers,
    /// for a client that reads one), `embed` (a server's player page
    /// and what that page has the
    /// client ask for) or `playlist` (the master, and the rendition
    /// chosen from it) — the stages of [`AniError::StreamServerFailed`]
    /// this client names.
    pub(crate) stage: &'static str,
    pub(crate) host: String,
}

impl Site {
    /// The chain at `stage`, asking the host `url` names.
    pub(crate) fn at(stage: &'static str, url: &str) -> Self {
        Self {
            stage,
            host: host_of(url),
        }
    }
}

/// The host a URL names, or the URL itself when it names none.
pub(crate) fn host_of(url: &str) -> String {
    url::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_string))
        .unwrap_or_else(|| url.to_string())
}

/// The verdict the client answers for an episode its chain did not
/// serve, by what the kept failure was. A dropped connection, a
/// timeout, or a page, payload or playlist the client could not use
/// is the stream server not serving, named for where the chain stood
/// — the host last asked or answering, and the step it was asked at
/// — and logged with its cause: the user is told the source's video server
/// did not serve the episode, where the failure under its own name
/// would tell them to check a connection that carried the play this
/// far, or that the app could not read a provider it read all the
/// way to this
/// host. A block, a rate limit, an answered status and the answered
/// absence stand as they are: each is a host answering, and the
/// resolver's walks above and the breaker read them for what they
/// say. So does a host
/// whose name did not resolve, which names the host already: what
/// answers it is the user's DNS or VPN settings, and the stream
/// server's sentence would send them to another episode on a host
/// they cannot reach.
pub(crate) fn stream_server_verdict(label: &str, weather: AniError, site: Site) -> AniError {
    match weather {
        AniError::Network | AniError::Timeout | AniError::ParseFailed { .. } => {
            tracing::warn!(
                stage = site.stage,
                host = %site.host,
                cause = %weather,
                "{label}: the stream server did not serve the episode"
            );
            AniError::StreamServerFailed {
                stage: site.stage,
                host: Some(site.host),
            }
        }
        answered => answered,
    }
}

/// The verdict when no server served a stream: the loudest failure
/// kept across the hosts, lifted to a parse failure when the mode had
/// a row the client could not read — that row may have been the
/// playable server, so the walk's end is the listing having changed
/// shape, not the episode having no stream — and the answered
/// absence only when every page merely lacked the payload and every
/// row was read. The lift ranks like any parse failure, so a
/// provider block still outranks it. Whatever rides with a failure —
/// the instant of the attempt that produced it, and where the chain
/// stood — rides with the verdict: the kept failure's, or the listing
/// attempt's when the doubt stands (`doubt` carries it when the mode
/// had such a row), and nothing when the absence is the verdict.
pub(crate) fn final_verdict<T: Default>(
    label: &str,
    kept: Option<(AniError, T)>,
    doubt: Option<T>,
    mode: &str,
) -> (AniError, T) {
    let doubt = doubt.map(|at| {
        (
            AniError::ParseFailed {
                detail: format!("{label} {mode} servers: a row the client could not read"),
            },
            at,
        )
    });
    match (kept, doubt) {
        (Some(kept), Some(doubt)) => weightier(kept, doubt),
        (Some(kept), None) => kept,
        (None, Some(doubt)) => doubt,
        (None, None) => (AniError::NoResults, T::default()),
    }
}

/// How loudly a host's failure speaks: a rate limit above all, any
/// other provider block above a parse failure — the block is what
/// the resolver's walk of a show's aliases stops on, the parse
/// failure is transient to it — a parse failure above a transport
/// failure —
/// a host whose name did
/// not resolve among them — a transport failure above the rest.
pub(crate) fn weather_rank(weather: &AniError) -> u8 {
    match weather {
        AniError::RateLimited { .. } | AniError::Upstream { status: 429 } => 4,
        w if w.is_provider_block() => 3,
        AniError::ParseFailed { .. } => 2,
        AniError::Network | AniError::DnsFailed { .. } | AniError::Timeout => 1,
        _ => 0,
    }
}

/// Whether a kept failure outranks a server the gate held past its
/// window: anything that is evidence about the provider does — a host that
/// did not answer or answered what the client cannot use, a block, a
/// rate limit, the listing's doubt — while an answered status and the
/// answered absence do not, by the walk's own rule that a server never
/// heard from may carry the stream where an answered status is that
/// host's own dead end.
pub(crate) fn outranks_an_untried_server(verdict: &AniError) -> bool {
    weather_rank(verdict) > 0
}

#[cfg(test)]
#[path = "walk_verdict_prop_test.rs"]
mod prop_tests;
