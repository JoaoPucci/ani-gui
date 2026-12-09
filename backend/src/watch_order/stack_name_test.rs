//! The franchise link's stack names the franchise: the name the
//! franchise page opened from it is titled with. The page draws a
//! placeholder of itself while its answer is read, and the name is
//! the line whose wrap moves everything under it; a show page that
//! already holds the stack hands the name on, so the placeholder sets
//! the very words the page will, and the page lands where it waited.
//!
//! Read off the wire, as the renderer reads it.

use proptest::prelude::*;
use serde_json::Value;

use super::strategies::{franchise_around_arb, rows_arb};
use super::wire::{franchise_view, show_view, ShowView, Stack};
use super::{Franchise, HistoryRow, WatchOrder};

use WatchOrder::{Linked, Released};

const TODAY: &str = "2026-11-02";

/// The stack a show page draws, in its strip or on its own, as sent.
fn stack(view: &ShowView) -> Option<Value> {
    let stack: Option<&Stack> = view
        .strip
        .as_ref()
        .map(|s| &s.stack)
        .or_else(|| view.link.as_ref().map(|l| &l.stack));
    stack.map(|s| serde_json::to_value(s).expect("a stack serializes"))
}

/// A payload with a run around it, any name, history rows, the page's
/// id (the anchor) and an order.
fn any_case() -> BoxedStrategy<(Franchise, Vec<HistoryRow>, WatchOrder)> {
    (
        franchise_around_arb(),
        "[A-Za-zÀ-ÿА-я0-9 :;!'’.-]{1,60}",
        prop::sample::select(&[Linked, Released][..]),
    )
        .prop_flat_map(|(mut f, name, order)| {
            f.name = name;
            let ids = f.entries.iter().map(|e| e.id.clone()).collect();
            (Just(f), rows_arb(ids), Just(order))
        })
        .boxed()
}

#[test]
fn a_shows_stack_names_its_franchise() {
    let f = Franchise {
        name: "That Time I Got Reincarnated as a Slime".into(),
        ..super::fixtures::payload("aot", "7442")
    };
    let view = show_view(&f, &[], "7442", Linked, TODAY);
    let stack = stack(&view).expect("the fixture's show page draws a franchise link");
    assert_eq!(stack["name"], "That Time I Got Reincarnated as a Slime");
}

proptest! {
    #[test]
    fn the_stack_names_what_the_page_it_opens_is_titled((f, rows, order) in any_case()) {
        let id = f.anchor.clone();
        let show = show_view(&f, &rows, &id, order, TODAY);
        let page = franchise_view(&f, &rows, &id, order, TODAY);
        if let Some(stack) = stack(&show) {
            prop_assert_eq!(&stack["name"], &Value::from(f.name.clone()));
            if let Some(page) = page.page.as_ref() {
                prop_assert_eq!(&stack["name"], &Value::from(page.name.clone()));
            }
        }
    }
}
