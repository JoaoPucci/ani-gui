//! How long a walk gives each server it bounds: the longest chain's
//! worth, and the windows carved from what the attempt has left —
//! split from the server order so each file stays inside the
//! complexity ratchet's per-file bar.

/// The per-server budget for a walk of these hosts, which a client
/// builds its walk with ([`super::walk::HostWalk::new`]): what a
/// server's window is carved from. One request's worth of patience is
/// five twelfths of this, and every bounded server is given the
/// longest chain's worth — its page, its sources answer, its master
/// and the chosen rendition, four requests ([`chain_reserve`]) —
/// before the walk steps to the next server. Sized against the
/// attempt the walk runs inside when a catalogue's client drives it,
/// as hianime's does: a provider with another behind it has twenty
/// seconds for its whole attempt, of which the search, the entry and
/// the listings take about a second and a half when the catalogue's
/// site is healthy, and a host that holds a connection open costs
/// the transport its full ten-second wait on each request it holds.
/// Six seconds makes that window ten, half of such an attempt, where
/// an unbounded server's chain — four requests, each inside the
/// transport's wait — could spend the whole of it with the episode's
/// other servers unasked, which is the outage of 2026-09-12 as the
/// walk would have met it.
///
/// The window holds time back for the servers still to come, so it
/// applies to every server but one: the last on a host the client
/// names as one it reads, or the listing's last when it names none
/// ([`super::servers::remainder_index`]) — the last server, in what
/// follows. The last server — a lone server included — runs on
/// whatever the attempt has left: the resolver above the client
/// cancels the attempt at its own deadline, and the transport below
/// it gives up on any one request at its own wait, so an unanswered
/// last server ends the attempt on one of those two limits rather
/// than on a window of its own.
/// Holding the last server to a window would cut off a chain that is
/// merely slower than it, with nobody left to give the time to. And
/// the window is the most a bounded server gets, not the least: told
/// the attempt's deadline, the walk gives each bounded server its share
/// of what the attempt has left once a whole chain's worth is held
/// back for the last ([`ServerCaps`], [`chain_reserve`]), so stalled
/// servers cannot spend the remainder that last server runs on. A
/// chain's worth and not this budget: the chain is four requests
/// deep, and the budget spread over four of them is less than a
/// loaded host takes to answer. What is held back is a share of the
/// attempt and never the whole of what is left of it: a bounded
/// server keeps at least the share it would have if what remained
/// were the chain's worth exactly, that worth split among the
/// servers ahead and the last together. When the attempt cannot
/// fund both that share and
/// the chain's worth behind it, the chain's worth is what gives way,
/// so no bounded server is skipped — or cut off a moment into its
/// chain — for want of a window while the attempt still runs. That
/// floor under the shares is settled at the walk's first server and
/// holds for the walk: a floor worked out again for each server
/// climbs as the servers ahead run out, and the last of them would
/// then be handed a wider window than the first had out of less.
pub const SERVER_ATTEMPT_BUDGET: std::time::Duration = std::time::Duration::from_secs(6);

/// How many requests the longest of a server's chains makes: on
/// megaplay's hosts the embed page, the sources answer, the master
/// playlist and the chosen rendition — four, each waiting on the one
/// before it. zokoanime's is three, its page carrying what megaplay
/// asks the sources endpoint for. Every server's window is sized for
/// the longest, and so is the reserve: a window is decided from the
/// listing's URL before the page is fetched, and the listing's URL
/// does not say which chain will run — a listed URL can be answered
/// with a redirect onto another host, and a zokoanime URL can land on
/// a megaplay page. Sized by the listed host, that chain would be a
/// request short.
pub const CHAIN_REQUESTS: u32 = 4;

/// What [`chain_reserve`] allows one request of that chain, written
/// as a fraction of the per-server budget: five twelfths of it, two
/// and a half seconds against the six-second budget. A CDN under load
/// answers a playlist in a couple of seconds and the transport gives
/// up on any one request at ten, so an allowance in that range is
/// what separates a chain that is merely slow from a host that has
/// stopped answering. It is a fraction of the budget rather than a
/// figure of its own so that the seam which shortens the budget to
/// milliseconds for the stalled-host tests shortens the reserve with
/// it, and the reserve cannot drift away from the budget it is carved
/// out of.
const REQUEST_ALLOWANCE_NUMERATOR: u32 = 5;
const REQUEST_ALLOWANCE_DENOMINATOR: u32 = 12;

/// What a chain of `requests` requests is worth at the allowance
/// above, carved from the per-server budget (`bound`). Every bounded
/// server's window and the reserve alike are the longest chain's
/// worth ([`chain_reserve`]) — ten seconds against the six-second
/// budget, of the twenty a provider has while another remains behind
/// it.
#[must_use]
pub fn chain_worth(bound: std::time::Duration, requests: u32) -> std::time::Duration {
    bound * requests * REQUEST_ALLOWANCE_NUMERATOR / REQUEST_ALLOWANCE_DENOMINATOR
}

/// The longest chain's worth: [`CHAIN_REQUESTS`] requests at the
/// allowance above ([`chain_worth`]) — ten seconds against the
/// six-second budget (`bound`), of the twenty a provider has while
/// another remains behind it. The window every bounded server is
/// given, and the time held back from them for the one that runs on
/// the attempt's remainder.
///
/// A whole chain rather than one budget, which is what a budget is
/// worth only while each of the chain's four requests answers inside
/// a quarter of it: a host answering in a second and a half apiece
/// is healthy by the transport's reckoning and slower than the
/// budget by the walk's, and a reserve of one budget leaves that
/// chain to be cancelled with the attempt while every request it
/// made was answered. Reserving the chain's length is what makes the last
/// server's time a property of the work it has to do rather than of
/// the budget the other servers' windows are carved from.
#[must_use]
pub fn chain_reserve(bound: std::time::Duration) -> std::time::Duration {
    chain_worth(bound, CHAIN_REQUESTS)
}

/// The windows a walk gives the servers it bounds, worked out where
/// the walk begins.
///
/// A bounded server's cap is the wider of two windows, and never
/// wider than the per-server window — the longest chain's worth
/// ([`chain_reserve`]) — nor than what the attempt has left when the
/// walk asks. One is its share of what remains once
/// the reserve — one chain's worth, for the server that runs on the
/// remainder ([`chain_reserve`]) — is held back, split evenly among
/// the bounded servers still to run before that one, this one
/// included. The other is the floor: the window such a share has
/// where what remains is the reserve exactly, that reserve split
/// evenly among the servers ahead and the remainder's alike. With
/// no remainder known the cap is that window; with no server ahead
/// of the remainder's (that server already behind) the cap is what
/// remains, under that window, with nothing held back.
///
/// The reserve gives way before a share does, and by as much as it
/// has to. What the walk has left is the attempt less the search,
/// the candidate and the listings, and a slow catalogue can leave
/// it the reserve and nothing over — or the reserve and a millisecond.
/// Held back whole wherever there is anything at all over it, the
/// reserve is the whole remainder in the first case and all but a
/// millisecond of it in the second, and a server ahead is capped at
/// nothing or at the millisecond: a chain of four sequential
/// requests, stepped over or cut off a millisecond in, while the
/// attempt still has time to spend and the server the time was
/// saved for may be the dead one. Worse, the second window is the
/// narrower of the two — a better attempt buying a healthy server
/// less — and a rule with a step down in it fails on the runs that
/// were going well, which is the failure nobody thinks to look for.
///
/// So the share a server ahead keeps never falls below the floor.
/// Below the reserve that even split is the whole rule. In the band
/// above it the split still governs and the reserve shrinks to fund
/// it, by the little the servers ahead are owed and no more. From
/// `reserve · (2·ahead + 1) / (ahead + 1)` upward the share of what
/// is over has grown back to that window and governs alone: the
/// reserve is held back whole again, and nothing of it is ever
/// spent to widen a share past what the remainder itself affords.
///
/// The floor is the walk's, and is settled once: what the attempt
/// has left and how many servers are still ahead are read afresh
/// before each server — so a server that answered early leaves what
/// it did not spend to the ones after it — but what those shares
/// may not fall below is not. Read afresh it would climb, since the
/// reserve is split with one fewer server each time: the same
/// reserve over one server and the remainder's is half of it where
/// over two and the remainder's it was a third. The second of two
/// stalled servers would then be handed a wider window than the
/// first had out of an attempt with less left in it, and the pair
/// would spend between them a reserve the attempt had set aside and
/// could afford, cancelling a chain that was answering. Settled at
/// the first server, the floor is one the walk funded there, and
/// what the servers ahead take between them leaves the remainder's
/// server the reserve whole wherever the attempt could fund both.
#[derive(Clone, Copy, Debug)]
pub struct ServerCaps {
    reserve: std::time::Duration,
    floor: std::time::Duration,
}

impl ServerCaps {
    /// The windows for a walk about to ask its first server: the
    /// `reserve` held back for the server that runs on the attempt's
    /// remainder — that server's chain's worth — what the attempt has
    /// left where the walk begins (`None` for a client running
    /// outside an attempt, which keeps each server's window) and how
    /// many bounded servers run `ahead` of the remainder's there.
    #[must_use]
    pub fn for_walk(
        reserve: std::time::Duration,
        remaining: Option<std::time::Duration>,
        ahead: usize,
    ) -> Self {
        let ahead = u32::try_from(ahead).unwrap_or(u32::MAX);
        let floor = remaining.map_or(std::time::Duration::ZERO, |remaining| {
            remaining.min(reserve) / ahead.saturating_add(1)
        });
        Self { reserve, floor }
    }

    /// One bounded server's cap, given the per-server window
    /// (`bound`), what the attempt has left where the walk asks for
    /// it and how many bounded servers are still to run before the
    /// remainder's, this one included.
    #[must_use]
    pub fn cap(
        &self,
        bound: std::time::Duration,
        remaining: Option<std::time::Duration>,
        ahead: usize,
    ) -> std::time::Duration {
        let Some(remaining) = remaining else {
            return bound;
        };
        let ahead = u32::try_from(ahead).unwrap_or(u32::MAX);
        if ahead == 0 {
            return bound.min(remaining);
        }
        let after_reserve = remaining.saturating_sub(self.reserve) / ahead;
        bound.min(remaining).min(after_reserve.max(self.floor))
    }

    /// The first bounded server's cap — the server the walk prefers,
    /// asked before any other: what the attempt holds over the
    /// reserve less the floor owed to each of the `ahead - 1` servers
    /// after it, up to the per-server window (`bound`) and to what
    /// the attempt has, and never narrower than its share
    /// ([`Self::cap`]) would be. The floors stay funded out of the
    /// surplus, so the reserve is not spent for them; the servers
    /// after it share what it leaves.
    ///
    /// The share splits the surplus evenly among the servers ahead,
    /// so two distinct megaplay pages ahead of a zokoanime server
    /// would halve the preferred server's window and cut off a
    /// loaded chain the attempt could fund whole, with the servers
    /// behind it asked in its place.
    #[must_use]
    pub fn first_cap(
        &self,
        bound: std::time::Duration,
        remaining: Option<std::time::Duration>,
        ahead: usize,
    ) -> std::time::Duration {
        let share = self.cap(bound, remaining, ahead);
        let Some(remaining) = remaining else {
            return share;
        };
        let ahead = u32::try_from(ahead).unwrap_or(u32::MAX);
        if ahead <= 1 {
            return share;
        }
        let owed = self.floor * (ahead - 1);
        let own = remaining.saturating_sub(self.reserve).saturating_sub(owed);
        bound.min(remaining).min(own).max(share)
    }
}

#[cfg(test)]
#[path = "windows_test.rs"]
mod tests;

#[cfg(test)]
#[path = "windows_prop_test.rs"]
mod prop_tests;
