//! Property coverage for the windows a walk gives an episode's
//! servers: a bounded server's cap, the floors the others keep, and
//! the reserve a whole chain is worth.

use super::*;
use proptest::prelude::*;

// ── a bounded server's share of the attempt's remainder ─────────────

proptest! {
    /// Told what the attempt had left where the walk began and how
    /// many servers ran ahead of the remainder's there, a walk caps
    /// a bounded server at the larger of two windows, and never at
    /// more than the fixed bound or than what the attempt has left
    /// when it asks: the server's share of what remains once one
    /// chain's worth — the reserve — is held back for the last
    /// server, and the floor the walk set out with, which is the
    /// window a server ahead has where what remains is the reserve
    /// exactly, that reserve split evenly among the servers ahead
    /// and the last alike. With no remainder known, the fixed bound;
    /// with no server ahead of the last (the last already behind),
    /// the remainder itself under the bound, nothing held back.
    ///
    /// The reserve gives way before a share does, and by as much as
    /// it has to. Below the reserve there is nothing left over to
    /// hold back and the even split is the whole rule, so every
    /// server ahead has a window to spend. Just above it the split
    /// still governs: the share of what is over is a sliver there,
    /// and a server capped at a sliver is a healthy chain cut off
    /// mid-request while the last server — which may be the dead one
    /// — takes the rest. So the reserve shrinks in that band rather
    /// than the share. From reserve·(2·ahead+1)/(ahead+1) upward the
    /// share of what is over has grown to that same window and
    /// governs alone, and the reserve is whole again: what the
    /// bounded servers spend between them never reaches into it.
    ///
    /// The floor is the walk's for the whole walk. Worked out again
    /// against what a later server finds — less of the attempt, and
    /// fewer servers to split the reserve with — it climbs, and a
    /// server that runs later is handed a wider window than the one
    /// before it had out of more. The share is what is read afresh,
    /// so a server that finished early leaves what it did not spend
    /// to the servers after it.
    #[test]
    fn a_bounded_servers_cap_is_its_share_of_the_remainder_after_the_reserve(
        bound_ms in 1u64..10_000,
        reserve_ms in 0u64..10_000,
        start_ms in proptest::option::of(0u64..60_000),
        ahead_at_start in 0usize..8,
        spent_ms in 0u64..60_000,
        run_down in 0usize..8,
    ) {
        let ms = std::time::Duration::from_millis;
        let caps = ServerCaps::for_walk(ms(reserve_ms), start_ms.map(ms), ahead_at_start);
        // Where the walk stands at one of its servers: never more of
        // the attempt left than it set out with, never more servers
        // ahead of the remainder's than it counted there.
        let ahead = ahead_at_start.saturating_sub(run_down);
        let remaining_ms = start_ms.map(|s| s.saturating_sub(spent_ms));
        let cap = caps.cap(ms(bound_ms), remaining_ms.map(ms), ahead);
        prop_assert!(cap <= ms(bound_ms));
        match remaining_ms {
            None => prop_assert_eq!(cap, ms(bound_ms)),
            Some(r) if ahead == 0 => prop_assert_eq!(cap, ms(bound_ms).min(ms(r))),
            Some(r) => {
                let ahead32 = u32::try_from(ahead).unwrap();
                let counted = u32::try_from(ahead_at_start).unwrap();
                let started_with = ms(start_ms.expect("a walk told a remainder began with one"));
                let floor = started_with.min(ms(reserve_ms)) / (counted + 1);
                let free = r.saturating_sub(reserve_ms);
                let after_reserve = ms(free) / ahead32;
                prop_assert_eq!(cap, ms(bound_ms).min(ms(r)).min(after_reserve.max(floor)));
                prop_assert!(cap <= ms(r), "{cap:?} of the {r}ms the attempt has");
                if r > 0 {
                    prop_assert!(
                        !cap.is_zero(),
                        "a server ahead of the remainder's was capped at nothing \
                         with {r}ms of the attempt left"
                    );
                }
                // Never narrower than the walk's floor, whatever is
                // over the reserve when this server is asked.
                prop_assert!(
                    cap >= ms(bound_ms).min(ms(r)).min(floor),
                    "{cap:?} is narrower than the {floor:?} the walk set out with"
                );
                if free >= bound_ms * ahead as u64 {
                    prop_assert_eq!(cap, ms(bound_ms));
                }
                let spent = cap * ahead32;
                if after_reserve >= floor {
                    // Above the band: what the bounded servers can
                    // spend between them never reaches into the
                    // reserve, so the server that runs on the
                    // remainder still finds the reserve there
                    // whenever the remainder held it in the first
                    // place.
                    prop_assert!(spent <= ms(free), "{spent:?} of {free}ms");
                    if r >= reserve_ms {
                        prop_assert!(
                            ms(r) - spent >= ms(reserve_ms),
                            "the last server was left {:?} of a {reserve_ms}ms reserve",
                            ms(r) - spent,
                        );
                    }
                } else if ms(r) >= floor * (ahead32 + 1) {
                    // In the band, and below it: the reserve is what
                    // gives way, and the remainder's server is still
                    // left no less than any one server ahead of it —
                    // which the floor affords for as long as the
                    // attempt still holds a window for each server
                    // ahead and one for the remainder's. A walk
                    // never asks below that: it funded the floor out
                    // of what it had at its first server, and the
                    // windows it hands out cannot spend past it (the
                    // walk-long property below).
                    prop_assert!(spent <= ms(r) - cap, "{spent:?} of {r}ms");
                }
            }
        }
    }
}

proptest! {
    /// The first bounded server's window is what the attempt holds
    /// over the reserve less the floor owed to each server after it,
    /// up to its bound and to what the attempt has: never narrower
    /// than its share would be, never so wide that a server after it
    /// is left less than its floor over the reserve, and the bound
    /// itself outside an attempt.
    #[test]
    fn the_first_bounded_servers_window_leaves_the_others_their_floors(
        bound_ms in 1u64..10_000,
        reserve_ms in 0u64..10_000,
        start_ms in 0u64..60_000,
        ahead in 1usize..8,
    ) {
        let ms = std::time::Duration::from_millis;
        let caps = ServerCaps::for_walk(ms(reserve_ms), Some(ms(start_ms)), ahead);
        let first = caps.first_cap(ms(bound_ms), Some(ms(start_ms)), ahead);
        let share = caps.cap(ms(bound_ms), Some(ms(start_ms)), ahead);
        let ahead32 = u32::try_from(ahead).unwrap();
        let floor = ms(start_ms).min(ms(reserve_ms)) / (ahead32 + 1);
        prop_assert!(first <= ms(bound_ms));
        prop_assert!(first <= ms(start_ms));
        prop_assert!(first >= share, "{:?} narrower than the share {:?}", first, share);
        let over = ms(start_ms).saturating_sub(ms(reserve_ms));
        let owed = floor * (ahead32 - 1);
        if over >= owed + floor {
            prop_assert!(
                over - first >= owed,
                "{:?} of {:?} over the reserve leaves the {} servers after it less than their {:?} floors",
                first, over, ahead - 1, floor
            );
        }
        prop_assert_eq!(caps.first_cap(ms(bound_ms), None, ahead), ms(bound_ms));
    }

    /// And a cap only ever widens as the attempt gains time. The
    /// walk reads what is left afresh before each bounded server,
    /// and a remainder that is larger must never buy a server a
    /// narrower window: a rule with a step down in it cuts a healthy
    /// chain short on the attempts that were going better, which is
    /// the failure nobody thinks to look for. Holding the reserve
    /// back whole from the first moment over it had exactly that
    /// step — a server ahead capped at half the reserve with the
    /// reserve left, and at a millisecond with the reserve and a
    /// millisecond.
    #[test]
    fn a_bounded_servers_cap_never_narrows_as_the_attempt_gains_time(
        bound_ms in 1u64..10_000,
        reserve_ms in 0u64..10_000,
        start_ms in 0u64..60_000,
        remaining_ms in 0u64..60_000,
        gained_ms in 0u64..60_000,
        ahead in 0usize..8,
    ) {
        let ms = std::time::Duration::from_millis;
        let caps = ServerCaps::for_walk(ms(reserve_ms), Some(ms(start_ms)), ahead);
        let cap = |r: u64| caps.cap(ms(bound_ms), Some(ms(r)), ahead);
        let less = cap(remaining_ms);
        let more = cap(remaining_ms + gained_ms);
        prop_assert!(
            more >= less,
            "{gained_ms}ms more of the attempt cut a server's cap from {less:?} to {more:?}"
        );
    }
}

proptest! {
    /// And the floor, being the walk's, is one the walk can afford
    /// all the way down its servers. Every window it hands out
    /// leaves the server that runs on the remainder either the
    /// reserve entire or a window as wide as the one just spent, so
    /// no server ahead is funded by cutting the last one short; and
    /// where the attempt set out able to fund the reserve and a
    /// share for each server ahead — where what was over the reserve
    /// at the first server, split among them, already reached the
    /// floor — the servers ahead never touch the reserve at all,
    /// however each of them spends what it was given. The first
    /// bounded server is asked as the only one ahead, as the walk
    /// asks it — its window is the whole of what is over the
    /// reserve, up to the bound — and the rest share what it leaves.
    ///
    /// That is the guarantee a floor read afresh for each server
    /// loses. Two servers ahead and a walk holding the reserve and
    /// two shares of it: the first takes its share, and the second,
    /// asked against the reserve split two ways rather than three,
    /// takes more than its own — so the chain behind them is
    /// cancelled on an attempt that had funded it.
    #[test]
    fn a_walk_leaves_the_remainders_server_the_reserve_it_set_out_able_to_fund(
        bound_ms in 1u64..10_000,
        reserve_ms in 0u64..10_000,
        start_ms in 0u64..60_000,
        ahead_at_start in 1usize..8,
        stalls in proptest::collection::vec(0u64..60_000, 8),
    ) {
        let ms = std::time::Duration::from_millis;
        let reserve = ms(reserve_ms);
        let start = ms(start_ms);
        let counted = u32::try_from(ahead_at_start).unwrap();
        let caps = ServerCaps::for_walk(reserve, Some(start), ahead_at_start);
        let floor = start.min(reserve) / (counted + 1);
        // An attempt that can fund the reserve and a window apiece:
        // it set out with the reserve in hand, and what is over the
        // reserve, split among the servers ahead, reaches the floor
        // under those windows. Short of the reserve there is nothing
        // over it to split, and a floor of zero would otherwise call
        // that funded.
        let funded = start >= reserve && start.saturating_sub(reserve) / counted >= floor;
        let mut remaining = start;
        for (i, stall) in stalls.iter().take(ahead_at_start).enumerate() {
            let ahead = ahead_at_start - i;
            let ahead32 = u32::try_from(ahead).unwrap();
            // The first bounded server is asked for its own window —
            // what is over the reserve less the floors owed to the
            // servers after it — as the walk asks it; the rest for
            // their share.
            let cap = if i == 0 {
                caps.first_cap(ms(bound_ms), Some(remaining), ahead)
            } else {
                caps.cap(ms(bound_ms), Some(remaining), ahead)
            };
            prop_assert!(cap <= remaining, "{cap:?} of the {remaining:?} left");
            // What the servers ahead are set to spend between them:
            // the first its own window and each server after it its
            // floor, or every one of them this same share.
            let spent_ahead = if i == 0 {
                cap + floor * (ahead32 - 1)
            } else {
                cap * ahead32
            };
            prop_assert!(
                remaining.saturating_sub(spent_ahead) >= reserve
                    || cap * (ahead32 + 1) <= remaining,
                "with {remaining:?} left and {ahead} ahead, a window of {cap:?} leaves the \
                 remainder's server neither the {reserve:?} reserve nor a window of its own"
            );
            // A server spends its window or answers inside it.
            remaining -= cap.min(ms(*stall));
        }
        if funded {
            prop_assert!(
                remaining >= reserve,
                "the servers ahead left {remaining:?} of a {reserve:?} reserve the attempt \
                 had funded at its first server"
            );
        }
    }
}

// ── the reserve a whole chain is worth ──────────────────────────────

proptest! {
    /// The reserve held back for the server that runs on the
    /// remainder is a whole chain's worth, and a chain is several
    /// sequential requests: whatever the per-server bound, the
    /// reserve outlasts it, since a bound spread over the chain's
    /// requests is what leaves a healthy loaded host cancelled. It
    /// is derived from the bound rather than fixed, so the seam that
    /// shortens the bound to milliseconds for the stalled-host tests
    /// shortens the reserve with it, and a longer bound never buys
    /// the last server less.
    /// A chain's worth grows with the requests it is sized for and
    /// with the base it is carved from, and the longest chain's worth
    /// is the reserve: the window every bounded server is given,
    /// whatever host the listing names, since which chain a page runs
    /// is known only once it is fetched.
    #[test]
    fn a_chains_worth_grows_with_its_requests_and_the_longest_is_the_reserve(
        bound_ms in 1u64..10_000,
        longer_ms in 0u64..10_000,
        requests in 1u32..CHAIN_REQUESTS,
    ) {
        let ms = std::time::Duration::from_millis;
        let worth = chain_worth(ms(bound_ms), requests);
        prop_assert!(worth > std::time::Duration::ZERO);
        prop_assert!(worth <= chain_worth(ms(bound_ms), requests + 1));
        prop_assert!(worth <= chain_worth(ms(bound_ms.max(longer_ms)), requests));
        prop_assert!(worth < chain_reserve(ms(bound_ms)));
        prop_assert_eq!(
            chain_worth(ms(bound_ms), CHAIN_REQUESTS),
            chain_reserve(ms(bound_ms))
        );
    }

    #[test]
    fn the_reserve_outlasts_the_bound_and_is_derived_from_it(
        bound_ms in 1u64..10_000,
        longer_ms in 1u64..10_000,
    ) {
        let ms = std::time::Duration::from_millis;
        let reserve = chain_reserve(ms(bound_ms));
        prop_assert!(
            reserve > ms(bound_ms),
            "a {bound_ms}ms bound reserved only {reserve:?}"
        );
        prop_assert!(
            reserve <= ms(bound_ms) * CHAIN_REQUESTS,
            "the reserve reached past the chain measured at a whole bound a request: {reserve:?}"
        );
        let longer = bound_ms.max(longer_ms);
        prop_assert!(chain_reserve(ms(longer)) >= reserve);
    }
}
