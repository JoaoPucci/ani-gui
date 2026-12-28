//! The pages a captioned ask tries, over any rows: the rows' order,
//! each page once, none passed over, none a site here cannot play.

use proptest::prelude::*;

use super::to_try;

fn page() -> impl Strategy<Value = String> {
    (0u8..6).prop_map(|n| format!("https://host.test/stream/{n}"))
}

proptest! {
    #[test]
    fn the_pages_tried_keep_the_rows_order_once_each(
        pages in prop::collection::vec(page(), 0..10),
        passed in prop::collection::vec(0u8..6, 0..4),
        unread in prop::collection::vec(0u8..6, 0..4),
    ) {
        let named = |list: &[u8], page: &str| {
            list.iter().any(|n| page == format!("https://host.test/stream/{n}"))
        };
        let tried = to_try(&pages, &|p| named(&passed, p), &|p| !named(&unread, p));
        // Every page tried is a row's, neither passed over nor unread.
        for page in &tried {
            prop_assert!(pages.contains(page));
            prop_assert!(!named(&passed, page));
            prop_assert!(!named(&unread, page));
        }
        // Each once.
        let mut seen = std::collections::HashSet::new();
        prop_assert!(tried.iter().all(|page| seen.insert(page.clone())));
        // Every page a row names that may be tried is tried, at its
        // first place in the rows' order.
        let mut expected: Vec<String> = Vec::new();
        for page in &pages {
            if !named(&passed, page) && !named(&unread, page) && !expected.contains(page) {
                expected.push(page.clone());
            }
        }
        prop_assert_eq!(tried, expected);
    }
}
