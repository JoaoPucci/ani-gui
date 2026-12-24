use super::*;

#[test]
fn compound_kanji_numbers_read_as_their_value() {
    for (text, n) in [
        ("一", 1),
        ("八", 8),
        ("十", 10),
        ("十二", 12),
        ("二十", 20),
        ("二十一", 21),
        ("百", 100),
        ("百二", 102),
    ] {
        assert_eq!(kanji_number(text), Some(n), "{text}");
    }
    assert_eq!(kanji_number("十a"), None);
    assert_eq!(kanji_number(""), None);
}

#[test]
fn only_a_number_where_one_is_expected_is_rewritten() {
    assert_eq!(with_kanji_numbers("ショー第十二部"), "ショー第12部");
    assert_eq!(with_kanji_numbers("怪獣八号"), "怪獣8号");
    assert_eq!(with_kanji_numbers("第二十一話"), "第21話");
    assert_eq!(with_kanji_numbers("一騎当千"), "一騎当千");
    assert_eq!(with_kanji_numbers("ショー 十"), "ショー 十");
}

#[test]
fn only_the_compound_way_writes_a_number_and_zero_is_zero() {
    for text in ["一二", "十十", "二二十", "百百", "十百", "一〇"] {
        assert_eq!(kanji_number(text), None, "{text}");
    }
    assert_eq!(kanji_number("〇"), Some(0));
    assert_eq!(with_kanji_numbers("第〇期"), "第0期");
    assert_eq!(with_kanji_numbers("一クラス"), "一クラス");
    assert_eq!(with_kanji_numbers("第二クール"), "第2クール");
}

#[test]
fn a_kanji_number_glued_after_digits_is_no_number() {
    // Rewritten, the run would join the digits before it and make a
    // number nobody wrote: "1十話" is no 110, "2八号" no 28.
    assert_eq!(with_kanji_numbers("1十話"), "1十話");
    assert_eq!(with_kanji_numbers("2八号"), "2八号");
    // after 第 it is the division's number as ever
    assert_eq!(with_kanji_numbers("1第十期"), "1第10期");
    let named = super::super::play_native_title_grammar::named_ordinals("Show 1十話");
    assert!(!named.contains(&110), "{named:?}");
    let named = super::super::play_native_title_grammar::named_ordinals("Show 2八号");
    assert!(!named.contains(&28), "{named:?}");
}

#[test]
fn a_kanji_number_with_digits_glued_straight_after_is_no_number() {
    // The other side of the same join: "第十2期" is no 102, and its 十
    // no 10 either, the run being glued to the digits after it.
    assert_eq!(with_kanji_numbers("第十2期"), "第十2期");
    assert_eq!(with_kanji_numbers("十2号"), "十2号");
    let named = super::super::play_native_title_grammar::named_ordinals("Show 第十2期");
    assert!(!named.contains(&102) && !named.contains(&10), "{named:?}");
}

proptest::proptest! {
    /// A kanji number before a counter is rewritten in digits after a
    /// Japanese letter, a mark or nothing, and left as written with a
    /// digit right before it or right after it, after 第 too.
    #[test]
    fn a_kanji_number_is_rewritten_unless_digits_are_glued_to_it(
        digit in proptest::char::range('0', '9'),
        before in proptest::sample::select(vec!["", "ショー", " ", "・"]),
        (kanji, n) in proptest::sample::select(vec![
            ("八", 8u32), ("十", 10), ("十二", 12), ("二十一", 21), ("百", 100), ("百二", 102),
        ]),
        counter in proptest::sample::select(vec!["号", "期", "話", "部", "クール"]),
    ) {
        let glued = format!("{digit}{kanji}{counter}");
        proptest::prop_assert_eq!(with_kanji_numbers(&glued), glued.clone());
        let followed = format!("第{kanji}{digit}{counter}");
        proptest::prop_assert_eq!(with_kanji_numbers(&followed), followed.clone());
        let apart = format!("{before}{kanji}{counter}");
        proptest::prop_assert_eq!(with_kanji_numbers(&apart), format!("{before}{n}{counter}"));
    }
}
