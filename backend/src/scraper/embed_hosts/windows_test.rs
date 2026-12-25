//! The windows a walk gives an episode's servers: the reserve held
//! for the server the remainder goes to, and the share each server
//! ahead of it is capped at.

use super::*;

/// The reserve is sized against the attempt it is carved out of. A
/// provider's attempt has twenty seconds for the search, the
/// candidate, the listings and every server together; the reserve
/// holds ten of them for the server that runs on the remainder,
/// which is a whole chain at a pace a loaded CDN keeps and still
/// leaves the attempt room for the work ahead of the walk and for a
/// bounded server besides.
#[test]
fn the_reserve_is_one_chain_of_the_attempts_budget() {
    let reserve = chain_reserve(SERVER_ATTEMPT_BUDGET);
    assert_eq!(reserve, std::time::Duration::from_secs(10), "{reserve:?}");
    assert!(
        reserve + SERVER_ATTEMPT_BUDGET < crate::commands::providers::PRIMARY_ATTEMPT_BUDGET,
        "the reserve left the attempt no room for a bounded server ahead of it: {reserve:?}"
    );
}

/// A bounded server's share is carved out of what the attempt has
/// left, and what it has left is not always more than the reserve:
/// the search, the candidate and the listings are spent before the
/// first server is asked, and a slow site can leave the walk the
/// reserve and nothing over. Held back whole there, the reserve
/// would cap every server ahead of the remainder's at nothing, and
/// each would be stepped over without a request window while the
/// attempt still ran — a stream the walk had and did not take,
/// should the remainder's server be the dead one. The reserve gives
/// way instead: what remains is split among the servers ahead and
/// the remainder's server alike, so each of them has a window, and
/// the remainder's server is left no less than any one of them.
#[test]
fn a_server_ahead_of_the_remainder_keeps_a_window_when_only_the_reserve_is_left() {
    let bound = SERVER_ATTEMPT_BUDGET;
    let reserve = chain_reserve(bound);
    for ahead in 1..4usize {
        for remaining in [std::time::Duration::from_millis(1), reserve / 2, reserve] {
            let cap = ServerCaps::for_walk(reserve, Some(remaining), ahead).cap(
                bound,
                Some(remaining),
                ahead,
            );
            assert!(
                !cap.is_zero(),
                "a healthy server was capped at nothing with {remaining:?} of the \
                 attempt left and {ahead} server(s) ahead of the remainder's"
            );
            assert!(cap <= bound, "{cap:?} past the per-server bound");
            assert!(
                cap <= remaining,
                "{cap:?} past the {remaining:?} the attempt has left"
            );
            let spent = cap * u32::try_from(ahead).expect("servers ahead");
            assert!(
                spent <= remaining - cap,
                "the servers ahead spent {spent:?} of {remaining:?} and left the \
                 remainder's server less than one of their shares"
            );
        }
    }
}

/// What remains does not stop at the reserve and then jump. A slow
/// site can leave the walk the reserve and a millisecond, and the
/// reserve held back whole from the first millisecond over it caps
/// every server ahead of the remainder's at that millisecond — a
/// narrower window than the same server had with *less* of the
/// attempt left, and far too narrow for a chain of four sequential
/// requests. A healthy server cut off there is a stream the walk
/// had and did not take, the more so when the server that runs on
/// the remainder is the dead one. The share is monotone in what
/// remains instead: from the reserve upward a server ahead keeps no
/// less than the share it had at the reserve itself. Each of these
/// is a walk of its own, asked at its first server, where what the
/// attempt has left is what it set out with.
#[test]
fn a_bounded_servers_share_does_not_collapse_just_above_the_reserve() {
    let bound = SERVER_ATTEMPT_BUDGET;
    let reserve = chain_reserve(bound);
    let at_reserve = ServerCaps::for_walk(reserve, Some(reserve), 1).cap(bound, Some(reserve), 1);
    assert_eq!(
        at_reserve,
        reserve / 2,
        "with only the reserve left, the server ahead and the remainder's split it evenly"
    );
    let sliver = std::time::Duration::from_millis(1);
    let just_over = ServerCaps::for_walk(reserve, Some(reserve + sliver), 1).cap(
        bound,
        Some(reserve + sliver),
        1,
    );
    assert!(
        just_over >= at_reserve,
        "a millisecond more of the attempt cut the server ahead from {at_reserve:?} \
         down to {just_over:?}"
    );
}

/// Above the band the reserve is whole again. The share of what is
/// over the reserve grows with what remains, and once it reaches
/// the window the server had at the reserve boundary — from
/// reserve·(2·ahead+1)/(ahead+1) upward — it governs alone: the
/// servers ahead take their shares of what is over, and the server
/// that runs on the remainder finds the reserve untouched. The
/// reserve is what gives way in the band, and only there.
#[test]
fn the_reserve_is_whole_again_once_the_share_after_it_reaches_the_boundary_share() {
    let bound = SERVER_ATTEMPT_BUDGET;
    let reserve = chain_reserve(bound);
    let ahead = 1u32;
    let whole_from = reserve * (2 * ahead + 1) / (ahead + 1);
    let cap = ServerCaps::for_walk(reserve, Some(whole_from), ahead as usize).cap(
        bound,
        Some(whole_from),
        ahead as usize,
    );
    assert_eq!(
        cap,
        (whole_from - reserve) / ahead,
        "the share is what is over the reserve, split among the servers ahead"
    );
    let left = whole_from - cap * ahead;
    assert!(
        left >= reserve,
        "the servers ahead reached into the reserve: {left:?} left of {reserve:?}"
    );
}

/// The floor under those windows belongs to the walk, not to the
/// server being asked. It is the window a server ahead has where
/// what remains is the reserve exactly — the reserve split among
/// the servers ahead and the remainder's server alike — and the
/// walk works it out once, before it asks anything, out of what the
/// attempt had left and how many servers ran ahead of the
/// remainder's there.
///
/// Worked out again for each server it climbs as the servers ahead
/// run out: the same reserve over one server and the remainder's is
/// half of it where over two and the remainder's it was a third. A
/// second stalled server is then handed a wider window than the
/// first had, out of an attempt with less left in it, and the pair
/// spend between them the reserve the attempt had set aside and
/// could afford. Held to the walk's floor, the second server keeps
/// what its own remainder affords — no wider than the first — and
/// the chain behind them finds the reserve whole.
#[test]
fn the_floor_under_a_bounded_servers_share_is_the_one_the_walk_set_out_with() {
    let bound = SERVER_ATTEMPT_BUDGET;
    let reserve = chain_reserve(bound);
    // The attempt has the reserve and a share for each of the two
    // servers ahead: wider than the walk's floor, the reserve over
    // three; narrower than the reserve over two, which is the floor
    // the second server meets when the floor is worked out again.
    let share = reserve * 2 / 5;
    let start = reserve + share * 2;
    let caps = ServerCaps::for_walk(reserve, Some(start), 2);
    let first = caps.cap(bound, Some(start), 2);
    assert_eq!(
        first, share,
        "the first server's share of what the attempt has over the reserve"
    );
    // The first server stalls out its whole window; the walk reads
    // what is left afresh for the second, one fewer server ahead.
    let left = start - first;
    let second = caps.cap(bound, Some(left), 1);
    assert!(
        second <= first,
        "the second server was handed {second:?} where the first had {first:?}, \
         out of an attempt with less left in it"
    );
    assert!(
        left - second >= reserve,
        "the two servers ahead reached {:?} into the {reserve:?} the attempt had funded",
        reserve.saturating_sub(left - second)
    );
}

/// A bounded server's window is a whole chain's worth — the longest
/// chain, four requests, at the allowance — whatever host the
/// listing names, since the page's shape, and so its chain, is known
/// only once fetched. The reserve is that same worth.
#[test]
fn every_bounded_servers_window_is_the_longest_chains_worth() {
    let budget = std::time::Duration::from_millis(1200);
    assert_eq!(CHAIN_REQUESTS, 4);
    assert_eq!(chain_worth(budget, CHAIN_REQUESTS), chain_reserve(budget));
    assert_eq!(
        chain_worth(budget, 4),
        std::time::Duration::from_millis(2000)
    );
    assert_eq!(
        chain_worth(budget, 3),
        std::time::Duration::from_millis(1500)
    );
}
