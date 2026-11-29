//! The flags file's signature: which files verify, and under which keys.

use super::{verify, Verdict};

const FILE: &[u8] = include_bytes!("../../tests/fixtures/flags-signature/flags.json");
const SIG: &str = include_str!("../../tests/fixtures/flags-signature/flags.json.minisig");
const SIG_BY_TWO: &str =
    include_str!("../../tests/fixtures/flags-signature/flags.json.by-key-two.minisig");
const KEY_ONE: &str = include_str!("../../tests/fixtures/flags-signature/test-key-one.pub");
const KEY_TWO: &str = include_str!("../../tests/fixtures/flags-signature/test-key-two.pub");
const TEST_RUN_KEY: &str = include_str!("../../tests/fixtures/flags-signature/test-run-key.pub");
const SIG_BY_TEST_RUN_KEY: &str =
    include_str!("../../tests/fixtures/flags-signature/flags.json.by-test-run-key.minisig");

fn keys(list: &[&'static str]) -> Vec<&'static str> {
    list.iter().map(|k| k.trim()).collect()
}

#[test]
fn a_file_signed_by_a_trusted_key_is_verified() {
    assert_eq!(
        verify(FILE, Some(SIG), &keys(&[KEY_ONE])),
        Verdict::Verified
    );
    assert_eq!(
        verify(FILE, Some(SIG), &keys(&[KEY_TWO, KEY_ONE])),
        Verdict::Verified,
        "any trusted key will do, so a rotation can ship the next key first"
    );
}

#[test]
fn a_missing_signature_is_unsigned() {
    assert_eq!(verify(FILE, None, &keys(&[KEY_ONE])), Verdict::Unsigned);
}

#[test]
fn a_signature_by_a_key_this_build_does_not_trust_is_refused() {
    assert_eq!(
        verify(FILE, Some(SIG_BY_TWO), &keys(&[KEY_ONE])),
        Verdict::Invalid
    );
}

#[test]
fn no_trusted_key_trusts_nothing() {
    assert_eq!(verify(FILE, Some(SIG), &[]), Verdict::Invalid);
}

#[test]
fn a_tampered_file_is_refused() {
    let tampered = String::from_utf8(FILE.to_vec())
        .expect("utf-8")
        .replace("\"test_a\": true", "\"test_a\": false");
    assert_ne!(tampered.as_bytes(), FILE);
    assert_eq!(
        verify(tampered.as_bytes(), Some(SIG), &keys(&[KEY_ONE])),
        Verdict::Invalid
    );
}

#[test]
fn a_tampered_trusted_comment_is_refused() {
    let sig = SIG.replace("timestamp:1793700000", "timestamp:1893700000");
    assert_ne!(sig, SIG);
    assert_eq!(
        verify(FILE, Some(&sig), &keys(&[KEY_ONE])),
        Verdict::Invalid
    );
}

#[test]
fn a_signature_that_is_not_one_is_refused() {
    for junk in ["", "hello", "untrusted comment: x\nnot base64\n"] {
        assert_eq!(
            verify(FILE, Some(junk), &keys(&[KEY_ONE])),
            Verdict::Invalid,
            "{junk:?}"
        );
    }
    assert_eq!(
        verify(FILE, Some(SIG), &["not a key"]),
        Verdict::Invalid,
        "a malformed trusted key trusts nothing"
    );
}

/// The maintainer's flags signing key, the second line of its
/// `minisign.pub`.
const MAINTAINER_KEY: &str = "RWTsXb9396ru60haWNO7XKMbM4jOx9xNkfLZxlqWu4aQZbzuAzd0YfPV";

/// Pinned to exactly the keys a release trusts. Adding or rotating a
/// key changes `TRUSTED_KEYS`, and this test changes with it; no other
/// test depends on which keys the list holds.
#[test]
fn the_shipped_build_trusts_exactly_the_maintainers_key() {
    assert_eq!(std::hint::black_box(super::TRUSTED_KEYS), &[MAINTAINER_KEY]);
    for key in super::TRUSTED_KEYS {
        assert!(
            minisign_verify::PublicKey::from_base64(key).is_ok(),
            "{key} is not a minisign public key, so it would trust nothing"
        );
    }
    assert_eq!(super::SIGNATURE_SUFFIX, ".minisig");
}

#[test]
fn no_test_key_is_ever_trusted() {
    for key in [KEY_ONE, KEY_TWO, TEST_RUN_KEY] {
        assert!(
            !std::hint::black_box(super::TRUSTED_KEYS).contains(&key.trim()),
            "a fixture key, whose secret anyone can derive, is in TRUSTED_KEYS"
        );
    }
}

/// The fixture keys' secrets are public, so a file any of them signed
/// is one anybody could have written: under the keys a release trusts
/// it turns nothing on, whatever those keys are.
#[test]
fn a_file_signed_by_a_fixture_key_fails_under_the_shipped_keys() {
    for (name, sig) in [
        ("key one", SIG),
        ("key two", SIG_BY_TWO),
        ("the test-run key", SIG_BY_TEST_RUN_KEY),
    ] {
        assert_eq!(
            verify(FILE, Some(sig), std::hint::black_box(super::TRUSTED_KEYS)),
            Verdict::Invalid,
            "a file signed by {name} verified under TRUSTED_KEYS"
        );
    }
}
