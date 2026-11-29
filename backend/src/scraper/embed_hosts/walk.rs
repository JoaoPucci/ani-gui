//! The walk of an episode's servers on the embed hosts: read each
//! server's page by its shape, resolve and validate the stream it
//! names, and step to the next when a host does not serve. Every
//! client whose episodes stream from these hosts runs it — hianime's,
//! over the servers its site lists, and any client that builds the
//! servers itself.

use crate::error::{AniError, Result};
use crate::scraper::fetch::Fetch;
use crate::scraper::provider::{Provider, ResolvedStream};

use super::servers::{chain_reserve, remainder_index, servers_for, ServerCaps, ServerEmbed};

#[path = "walk_read.rs"]
mod read;
#[path = "walk_verdict.rs"]
mod verdict;
#[cfg(test)]
pub(crate) use verdict::host_of;
pub(crate) use verdict::{
    final_verdict, outranks_an_untried_server, payload_missing_verdict, stream_server_verdict,
    weightier, Site,
};

/// The walk's state: the transport, the referer embed pages are asked
/// with, the per-server budget and what the walk last learned about
/// its attempt. One per client, which reaches the hosts through it.
pub struct HostWalk<F> {
    fetch: F,
    /// The label the walk's log lines and failure details name the
    /// client by.
    label: &'static str,
    /// The `Referer` every embed page is asked with: the embed hosts
    /// check that a site sent the viewer. `None` asks each page with
    /// its own origin.
    page_referer: Option<String>,
    /// Whether megaplay's own error card — the page it answers, under
    /// a 200 status, for an address it has nothing at — is read as the
    /// 404 it says. A client that builds the address itself meets that
    /// card for every episode a host lacks; a client whose servers the
    /// site listed meets it only for a listed row gone bad, and keeps
    /// reading it as a page it does not recognise.
    reads_megaplay_card: bool,
    server_budget: std::time::Duration,
    /// The deadline of the walk's attempt this client runs under,
    /// when the walk has told it one ([`Provider::bound_attempt`]).
    attempt_deadline: std::sync::Mutex<Option<tokio::time::Instant>>,
    /// The instant of the attempt that produced the failure the
    /// server walk last kept, with the transport's stamp as it stood
    /// when the walk ended: the kept failure may come from an earlier
    /// server than the walk's last fetch, and the gate must be told
    /// when that failure was observed, not when the walk finished. A
    /// fetch after the walk moves the transport's stamp, and the
    /// kept instant no longer applies. A verdict no attempt produced
    /// — the walk ended on servers whose chains the gate held past
    /// their windows — is kept the same way, with no instant.
    kept_attempt_at: std::sync::Mutex<Option<KeptAttempt>>,
    /// The URL of the client's latest request: the URL asked, until it
    /// answers, then the URL it answered from. The transport follows
    /// redirects, so the host that answers is not always the host that
    /// was named — the listing's embed URL lands on another host, the
    /// payload's master has been moved by its CDN — and a master names
    /// renditions on CDNs of their own. A failure that ends a server's
    /// chain is named for this host, the one that actually failed
    /// ([`Self::last_url`]), not for the one first named.
    last_url: std::sync::Mutex<Option<String>>,
}

/// See [`HostWalk::kept_attempt_at`].
#[derive(Clone, Copy)]
struct KeptAttempt {
    /// The attempt that produced the kept failure, or `None` for a
    /// verdict no attempt produced: the walk's bound cut a server off
    /// while the gate still held its request.
    at: Option<tokio::time::Instant>,
    transport_then: Option<tokio::time::Instant>,
}

/// A page the client fetched and the URL it came from. The two
/// travel together because a redirect makes them differ: the embed
/// URLs the listing hands out move hosts, and the page that arrives
/// is the one whose host answers for it.
pub(crate) struct Page {
    /// The page's content.
    pub(crate) body: String,
    /// The URL the transport ended on, the request's own when
    /// nothing redirected.
    pub(crate) url: String,
}

impl<F: Fetch> HostWalk<F> {
    /// A walk over `fetch`, its embed pages asked with `page_referer`,
    /// its log lines and details naming `label`, each bounded server
    /// given `server_budget` at most.
    pub fn new(
        fetch: F,
        label: &'static str,
        page_referer: String,
        server_budget: std::time::Duration,
    ) -> Self {
        Self {
            fetch,
            label,
            page_referer: Some(page_referer),
            reads_megaplay_card: false,
            server_budget,
            attempt_deadline: std::sync::Mutex::new(None),
            kept_attempt_at: std::sync::Mutex::new(None),
            last_url: std::sync::Mutex::new(None),
        }
    }

    /// The walk asking each embed page with the page's own origin as
    /// its `Referer`, rather than one fixed referer.
    #[must_use]
    pub fn referring_from_each_page(mut self) -> Self {
        self.page_referer = None;
        self
    }

    /// The walk reading megaplay's error card as the 404 it says
    /// ([`super::megaplay::is_error_card`]).
    #[must_use]
    pub fn reading_megaplay_card(mut self) -> Self {
        self.reads_megaplay_card = true;
        self
    }

    /// Whether `page` is a host's own answer that it has nothing at the
    /// address: zokoanime's not-found card, and megaplay's error card
    /// when this walk reads it.
    pub(crate) fn is_absence(&self, page: &str) -> bool {
        super::embed::is_not_found_page(page)
            || (self.reads_megaplay_card && super::megaplay::is_error_card(page))
    }

    /// The `Referer` the embed page at `url` is asked with.
    pub(crate) fn referer_for(&self, url: &str) -> String {
        match &self.page_referer {
            Some(fixed) => fixed.clone(),
            None => super::embed::embed_origin(url).unwrap_or_default(),
        }
    }

    /// Replace the per-server budget — the stalled-host tests' seam.
    #[cfg(test)]
    pub(crate) fn set_server_budget(&mut self, budget: std::time::Duration) {
        self.server_budget = budget;
    }

    /// The transport the walk fetches through.
    pub fn transport(&self) -> &F {
        &self.fetch
    }

    /// Record the URL of the client's latest request — asked before
    /// the fetch, and where it ended once it answered — so a failure
    /// that ends a server's chain can be named for the host that
    /// actually failed ([`Self::last_url`]).
    pub(crate) fn note_url(&self, url: &str) {
        *self.last_url.lock().expect("last url") = Some(url.to_string());
    }

    /// The URL of the client's latest request: where it ended when it
    /// answered, the URL asked while nothing has.
    fn last_url(&self) -> Option<String> {
        self.last_url.lock().expect("last url").clone()
    }

    /// The stream an episode plays in `mode` at `quality`, from the
    /// first of `servers` that serves it, the playlists fetched
    /// through `provider` ([`Provider::playlist_at`]). `doubt`, when
    /// set, is the listing's uncertainty about the mode, with the
    /// listing attempt's instant and where it stood.
    ///
    /// # Errors
    /// The loudest failure the servers met ([`weightier`]), named for
    /// where the chain stood ([`stream_server_verdict`]).
    pub(crate) async fn walk(
        &self,
        provider: &(dyn Provider + '_),
        servers: Vec<ServerEmbed>,
        mode: &str,
        quality: &str,
        doubt: Option<(Option<tokio::time::Instant>, Site)>,
    ) -> Result<ResolvedStream> {
        // The first server whose page yields a stream that serves the
        // play wins ([`Self::read_server`], [`Self::resolved`]);
        // every other outcome is stepped over and remembered, and
        // the loudest surfaces when no server served a stream
        // ([`weightier`]): a rate limit above everything, since it
        // alone opens the breaker's advertised pause at once; then a
        // host that refused or failed, which speaks for the provider
        // and is what the shared walk stops on; then a page, a
        // sources answer or a master the client cannot use — the key
        // does not open it, the source is nothing the transport
        // fetches, the sources came back encrypted, the master is not
        // a playlist — which is the site having changed and the
        // client no longer reading it, transient to the shared walk;
        // then a dropped connection; then an answered status. A page
        // of neither shape says what its host does
        // ([`payload_missing_verdict`]): from a host the client reads
        // it is the site having changed shape, a parse failure like a
        // blob the key no longer opens; from a host the client never
        // read it says nothing and is stepped over, and an episode
        // with only those has no stream. A fetch the gate refuses is
        // not the host's weather at all but the gate speaking — a
        // breaker opened, or a pause began, between two fetches of a
        // background walk — and ends the walk as it is: no later
        // server is asked, and the shared walk stops on it rather
        // than recording a dead end.
        //
        // Each server's chain but one has its own bound: a host that
        // holds a connection open without answering would otherwise
        // spend, on one server, the time the walk's attempt had left
        // for the rest, and the attempt would time out with a healthy
        // server unasked. A server cut off at its bound is stepped
        // over like one whose connection dropped; the transport's
        // child is killed with the future it ran under. One server has
        // no rest to hold time back for and runs on the attempt's
        // remainder, bounded by the walk around this client — the
        // attempt's deadline above, the transport's per-request wait
        // below — so a chain slower than the bound is still served
        // when it is that one ([`remainder_index`]): the last on a
        // host the client names as one it reads, since the hosts the
        // listing trails behind it are stepped over unread; or, when
        // no listed host is named, the listing's last server, since a
        // page is read by its shape from any host and which one reads
        // is not known before the fetch. The limit that accepts: a
        // server on an unnamed host ahead of that position keeps the
        // bound even when its page would read, so that a trailing host
        // the client never read takes no time from a named one.
        //
        // The bound is the walk's per-server budget at most —
        // hianime's is its `SERVER_ATTEMPT_BUDGET` — and less
        // when the attempt's deadline says so ([`ServerCaps`]): the
        // attempt above this client bounds the search, the candidate,
        // the listings and the servers together, and part of it is
        // spent before the first server is asked, so a fixed bound per
        // server would let a few stalled servers spend what the
        // remainder's server needed. Told the deadline
        // ([`Provider::bound_attempt`]), the walk gives each bounded
        // server its share of what remains once the reserve is held
        // back for the remainder's server, and a stalled server is
        // cut off the sooner for it. A client run outside an attempt
        // knows no deadline and keeps the fixed bound.
        //
        // The reserve is a whole chain's worth ([`chain_reserve`]),
        // not one bound. A chain is four requests deep — the embed
        // page, the sources answer, the master and the rendition —
        // and each waits on the one before it, so a bound held back
        // is a bound spread over four. A CDN under load answers each
        // of them in a second or two, well inside the transport's
        // own wait and past a quarter of the bound, and a reserve of
        // one bound would leave that chain cancelled with the
        // attempt on the last server the walk had, every request it
        // made having been answered.
        //
        // The reserve gives way before a share does, and by as much
        // as it has to. What the walk has left is the attempt less
        // the search, the candidate and the listings, and a slow
        // site can leave it the reserve and nothing over — or the
        // reserve and a millisecond. Held back whole in either case,
        // the reserve is the whole remainder, or all but that
        // millisecond of it, and a server ahead of the remainder's
        // is capped at nothing or at the millisecond: stepped over
        // unasked, or cut off a request into a chain of four, while
        // the attempt still has time to spend — a healthy server not
        // tried, and the episode lost when the remainder's server is
        // the dead one. The second is the worse of the two for being
        // the narrower window: more of the attempt left, and less of
        // it given to the same healthy server.
        //
        // So a bounded server keeps at least the share it would have
        // if what remained were the reserve exactly — the reserve
        // split evenly among the servers ahead and the remainder's
        // server alike. Below the reserve that split is the whole
        // rule. Just above it the split still governs and the
        // reserve shrinks by what the servers ahead are owed, no
        // more. Once what is over the reserve has grown back to that
        // share, the reserve is held back whole again and the share
        // is what is over, as it was ([`ServerCaps`]).
        //
        // That floor is worked out once, here, out of what the
        // attempt has left before the first server is asked and how
        // many servers run ahead of the remainder's. What remains
        // and what is still ahead are read afresh for each server,
        // so a server that answered early leaves what it did not
        // spend to the ones behind it; the floor under those shares
        // is not, because it climbs when it is. The reserve split
        // with one server ahead and the remainder's is half of it
        // where, with two ahead and the remainder's, it was a third,
        // so the second of two stalled servers would be handed a
        // wider window than the first had out of an attempt with
        // less left in it — and the pair would spend between them a
        // reserve this walk had set aside and could afford, leaving
        // a chain that was answering to be cancelled with the
        // attempt.
        // Beside each kept failure: the instant of the attempt that
        // produced it, and where the chain stood when it did.
        let mut kept: Option<(AniError, (Option<tokio::time::Instant>, Site))> = None;
        let ordered = servers_for(&servers, mode);
        let unbounded = remainder_index(&ordered);
        let deadline = *self.attempt_deadline.lock().expect("attempt deadline");
        let remaining =
            || deadline.map(|at| at.saturating_duration_since(tokio::time::Instant::now()));
        // Each bounded server's window, and the reserve held back for
        // the remainder's server, is the longest chain's worth
        // ([`chain_reserve`]): the walk tries megaplay's four-request
        // chain first, and a loaded host answering each request inside
        // the allowance would outlast one bound spread over four. The
        // longest for every server, whatever host the listing names —
        // the window is decided before the page is fetched, and a
        // listed URL can redirect onto a host whose chain is longer.
        let bound = chain_reserve(self.server_budget);
        let caps = ServerCaps::for_walk(bound, remaining(), unbounded.unwrap_or(0));
        // How many servers went untried: each cut off at its window
        // while the gate still held its chain's latest request, so
        // the request the window cut off reached no host.
        let mut held_at_gate = 0usize;
        for (i, server) in ordered.into_iter().enumerate() {
            // A page is judged by the host that served it, which is
            // not always the host the listing named: the transport
            // follows redirects, and an embed URL that moves hosts
            // ends on a page whose own origin is the one the CDN
            // checks and whose own host decides whether this client
            // reads pages of that shape at all ([`Self::read_server`]
            // hands that host back beside the outcome). The listing's
            // URL keys what is decided before the page exists — which
            // servers are tried and in what order ([`servers_for`]),
            // and what the request asks for.
            // Where the chain stands — the step it is at — kept beside
            // it and moved as it advances, read once the chain has
            // ended or been cut off, which is why it lives beside the
            // future rather than in its result. The host a failure is
            // named for is not decided here: it is the host the client
            // last asked, or that last answered, which `page` records
            // for every request ([`Self::last_url`]) — the host a
            // redirect landed the embed page on, the host that page
            // sent the sources request to, the master the CDN moved,
            // the rendition on another CDN. The embed URL is noted
            // first, so the record never holds the previous server's
            // or the listing's URL when this chain's is read — a chain
            // cut off at nothing has still asked for its page, since
            // the deadline polls it once before it elapses, but the
            // name must not depend on that.
            self.note_url(&server.embed_url);
            let stage = std::sync::Mutex::new("embed");
            let chain = async {
                let (outcome, served_by) = self.read_server(server).await;
                let outcome = match outcome {
                    Ok(payload) => {
                        *stage.lock().expect("stage") = "playlist";
                        self.resolved(provider, &served_by, payload, quality).await
                    }
                    Err(e) => Err(e),
                };
                (outcome, served_by)
            };
            let (outcome, served_by) = if unbounded == Some(i) {
                chain.await
            } else {
                let ahead = unbounded.map_or(0, |u| u.saturating_sub(i));
                // The first bounded server — the one the walk prefers
                // — is given its own window rather than an even share
                // with the servers after it ([`ServerCaps::first_cap`]).
                let cap = if i == 0 {
                    caps.first_cap(bound, remaining(), ahead)
                } else {
                    caps.cap(bound, remaining(), ahead)
                };
                match tokio::time::timeout(cap, chain).await {
                    Ok(outcome) => outcome,
                    // Cut off while the gate still held the chain's
                    // latest request — a paced background resolve
                    // queued behind a page warm's other chains.
                    // Whatever the chain asked before was answered,
                    // and the request the window cut off reached no
                    // host: no host failed. Nothing is kept for the
                    // server; the walk counts it untried and steps on.
                    Err(_elapsed) if self.fetch.awaiting_admission() => {
                        held_at_gate += 1;
                        continue;
                    }
                    // Cut off: the listing's URL stands in for the host
                    // that served the page, which nothing reads for a
                    // timeout — the failure is named for the URL last
                    // asked ([`Self::last_url`]).
                    Err(_elapsed) => (Err(AniError::Timeout), server.embed_url.clone()),
                }
            };
            // The attempt that produced this outcome, read before the
            // next server's fetch moves the transport's stamp, and
            // where the chain stood when it did: the step, and the
            // host last asked or answering.
            let at = self.fetch.last_attempt_at();
            let site = Site::at(
                stage.into_inner().expect("stage"),
                &self.last_url().expect("noted before the chain"),
            );
            let weather = match outcome {
                Ok(stream) => return Ok(stream),
                Err(AniError::NoResults) => match payload_missing_verdict(self.label, &served_by) {
                    Some(e) => e,
                    None => continue,
                },
                Err(AniError::GateRefused) => return Err(AniError::GateRefused),
                Err(e) => e,
            };
            kept = Some(match kept.take() {
                Some(so_far) => weightier(so_far, (weather, (at, site))),
                None => (weather, (at, site)),
            });
        }
        let (verdict, (at, site)) = final_verdict(self.label, kept, doubt, mode);
        if held_at_gate > 0 && !outranks_an_untried_server(&verdict) {
            // A server whose chain the gate held past its window may
            // carry the stream, so the walk's end is neither the
            // answered absence nor a host's own dead end: it is the
            // attempt's time running out, under its own name and
            // stamped with no attempt, since no host failed — the
            // deadline's shape, which the breaker reads as ambiguous
            // for a paced background resolve and records nothing on.
            // Logged, since the caller's line for it reads like the
            // attempt budget's elapse.
            tracing::debug!(
                untried = held_at_gate,
                "{}: the gate held a server's request past its window; the attempt's time ran out at the gate",
                self.label
            );
            *self.kept_attempt_at.lock().expect("kept attempt lock") = Some(KeptAttempt {
                at: None,
                transport_then: self.fetch.last_attempt_at(),
            });
            return Err(AniError::Timeout);
        }
        if let Some(at) = at {
            *self.kept_attempt_at.lock().expect("kept attempt lock") = Some(KeptAttempt {
                at: Some(at),
                transport_then: self.fetch.last_attempt_at(),
            });
        }
        Err(stream_server_verdict(self.label, verdict, site))
    }

    /// The post-admission start of the walk's most recent attempt, as
    /// [`Provider::last_attempt_at`] reports it.
    pub(crate) fn last_attempt_at(&self) -> Option<tokio::time::Instant> {
        let transport = self.fetch.last_attempt_at();
        match *self.kept_attempt_at.lock().expect("kept attempt lock") {
            // The walk's kept failure, while no fetch has moved the
            // transport's stamp since the walk ended — or none, for a
            // verdict no attempt produced.
            Some(kept) if kept.transport_then == transport => kept.at,
            _ => transport,
        }
    }

    /// The attempt's deadline, as [`Provider::bound_attempt`] tells it.
    pub(crate) fn bound_attempt(&self, deadline: Option<tokio::time::Instant>) {
        *self.attempt_deadline.lock().expect("attempt deadline") = deadline;
    }
}
