//! How the production reader asks for a segment's range and reads the
//! answer: split from `files.rs` for the per-file complexity bar.

use crate::error::AniError;
use crate::scraper::hls::ByteRange;

/// How a host answered: with the whole of what its address serves, or
/// with a range (206), from where its `Content-Range` says, when it
/// says.
pub(super) enum Answer {
    /// The whole.
    Whole,
    /// A range, from the offset said, if one was.
    Range(Option<u64>),
}

impl Answer {
    /// How `response` answers.
    pub(super) fn of(response: &reqwest::Response) -> Self {
        if response.status() != reqwest::StatusCode::PARTIAL_CONTENT {
            return Self::Whole;
        }
        Self::Range(
            response
                .headers()
                .get(reqwest::header::CONTENT_RANGE)
                .and_then(|v| v.to_str().ok())
                .and_then(said_start),
        )
    }
}

/// The offset a `Content-Range` value, `bytes first-last/total`, says
/// its bytes start from.
fn said_start(value: &str) -> Option<u64> {
    let (first, _) = value.trim().strip_prefix("bytes ")?.split_once('-')?;
    first.trim().parse().ok()
}

/// The `Range` header asking for `range`. A range of no bytes names no
/// last byte, and is asked whole.
pub(super) fn asked(range: ByteRange) -> Option<String> {
    let last = range.start.checked_add(range.len.checked_sub(1)?)?;
    Some(format!("bytes={}-{last}", range.start))
}

/// `range` of `body`, answered as `answer` says: a whole has the range
/// taken from it, and a range is the one asked only with as many bytes
/// as asked, from where it was asked, when the host says where.
pub(super) fn answered(
    body: Vec<u8>,
    answer: Answer,
    range: ByteRange,
) -> Result<Vec<u8>, AniError> {
    match answer {
        Answer::Whole => within(&body, range),
        Answer::Range(said)
            if u64::try_from(body.len()) == Ok(range.len)
                && said.is_none_or(|start| start == range.start) =>
        {
            Ok(body)
        }
        Answer::Range(_) => Err(AniError::ParseFailed {
            detail: "a segment's range answered with other bytes".into(),
        }),
    }
}

/// The bytes `range` names of `whole`, or the failure of a range past
/// its end.
pub(super) fn within(whole: &[u8], range: ByteRange) -> Result<Vec<u8>, AniError> {
    usize::try_from(range.start)
        .ok()
        .zip(usize::try_from(range.len).ok())
        .and_then(|(start, len)| whole.get(start..start.checked_add(len)?))
        .map(<[u8]>::to_vec)
        .ok_or_else(|| AniError::ParseFailed {
            detail: "a segment's range past what its address served".into(),
        })
}

#[cfg(test)]
#[path = "files_range_test.rs"]
mod tests;
