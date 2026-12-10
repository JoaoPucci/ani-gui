//! The same-source comparison of section 5.2, steps 2 to 6: the
//! source's sub of the episode read beside the dub, their layouts
//! compared, then one whole segment a third of the way in, then one
//! two thirds in. The sub's and the dub's reads at each step go out
//! together.

use super::{StreamFiles, Verdict};
use crate::scraper::hls::{
    at_fraction, from_sync, lowest_common, same_layout, segments, stream_start, Segment,
};
use crate::sources::{Cx, Served};

/// How many bytes a segment holding no transport stream, such as a
/// fragmented-MP4 one, must hold for its bytes to say anything, like
/// or unlike another's: a placeholder a host answers with in a
/// segment's place is smaller. A choice, not a measurement: the
/// measurement's segments at the lowest quality had a median of
/// 0.64 MB.
pub const NO_STREAM_FLOOR: usize = 64 * 1024;

/// The places the comparison reads one segment at, as fractions of the
/// whole, in order: a third, then two thirds of the way in.
pub const POSITIONS: [(u32, u32); 2] = [(1, 3), (2, 3)];

/// The verdict of a comparison that found the two files' layouts
/// `alike` or not, and, while they were alike, the segments at each of
/// [`POSITIONS`] in turn the same or not, up to the first that was not
/// read. Pure: what each step found decides the next.
#[must_use]
pub fn decide(alike: bool, same_at: &[bool]) -> Verdict {
    match (alike, same_at) {
        (false, _) | (true, [false, ..]) => Verdict::Real,
        (true, [true, true, ..]) => Verdict::SameAsSub,
        _ => Verdict::Unknown,
    }
}

/// One file's playlist as read: its text as the player reads it and
/// where it was served from, with the referer its reads are asked with
/// and what it defines for the media playlists it names to import.
pub(super) struct Read<'a> {
    pub text: String,
    pub from: String,
    pub referer: Option<&'a str>,
    pub defines: super::Variables,
}

/// The comparison of the dub, whose master (or media playlist) `dub`
/// is in hand, with the same source's sub `sub`, read through `files`.
/// Any read that fails, or a pair of files that cannot be set side by
/// side, says nothing: [`Verdict::Unknown`].
pub(super) async fn compared(
    files: &dyn StreamFiles,
    cx: &Cx,
    sub: &Served,
    dub: &Read<'_>,
) -> Verdict {
    let referer = sub.stream.referer.as_deref();
    let Ok((text, from)) = files.text(cx, &sub.stream.url, referer).await else {
        return Verdict::Unknown;
    };
    let sub = Read {
        defines: super::defines(&text, &from),
        text: super::as_read(&text, &from, &super::Variables::new()),
        from,
        referer,
    };
    let Some((sub_list, dub_list)) = side_by_side(files, cx, &sub, dub).await else {
        return Verdict::Unknown;
    };
    if !same_layout(&sub_list, &dub_list) {
        return decide(false, &[]);
    }
    let mut same_at = Vec::with_capacity(POSITIONS.len());
    for (num, den) in POSITIONS {
        let Some(i) = at_fraction(&dub_list, num, den) else {
            return Verdict::Unknown;
        };
        let (Ok(a), Ok(b)) = tokio::join!(
            read(files, cx, &sub_list[i], sub.referer),
            read(files, cx, &dub_list[i], dub.referer),
        ) else {
            return Verdict::Unknown;
        };
        // A placeholder on either side, nothing read among them, is no
        // segment to compare.
        if placeholder(&a) || placeholder(&b) {
            return Verdict::Unknown;
        }
        let same = from_sync(&a) == from_sync(&b);
        same_at.push(same);
        if !same {
            break;
        }
    }
    decide(true, &same_at)
}

/// The segments of the sub and the dub to compare: the two media
/// playlists as read, or, for two masters, the renditions at the lowest
/// height both offer. `None` for a master beside a media playlist, for
/// masters that share no height, and for a read that fails.
async fn side_by_side(
    files: &dyn StreamFiles,
    cx: &Cx,
    sub: &Read<'_>,
    dub: &Read<'_>,
) -> Option<(Vec<Segment>, Vec<Segment>)> {
    match (
        segments(&sub.text, &sub.from),
        segments(&dub.text, &dub.from),
    ) {
        (Some(a), Some(b)) => Some((a, b)),
        (None, None) => {
            let (a, b) = lowest_common(&sub.text, &sub.from, &dub.text, &dub.from)?;
            let (a, b) = tokio::join!(
                files.text(cx, &a, sub.referer),
                files.text(cx, &b, dub.referer),
            );
            let ((a_text, a_from), (b_text, b_from)) = (a.ok()?, b.ok()?);
            // Each media playlist imports from the master that named it.
            let (a_text, b_text) = (
                super::as_read(&a_text, &a_from, &sub.defines),
                super::as_read(&b_text, &b_from, &dub.defines),
            );
            Some((segments(&a_text, &a_from)?, segments(&b_text, &b_from)?))
        }
        _ => None,
    }
}

/// `segment`'s bytes, asked with `referer`: its range of what its
/// address serves, when its playlist gives one, as the player reads
/// it, or what its address serves.
async fn read(
    files: &dyn StreamFiles,
    cx: &Cx,
    segment: &Segment,
    referer: Option<&str>,
) -> Result<Vec<u8>, crate::error::AniError> {
    match segment.range {
        Some(range) => files.range(cx, &segment.url, referer, range).await,
        None => files.bytes(cx, &segment.url, referer).await,
    }
}

/// Whether `segment` is no segment to compare: holding no transport
/// stream in fewer than [`NO_STREAM_FLOOR`] bytes, as nothing does.
fn placeholder(segment: &[u8]) -> bool {
    stream_start(segment).is_none() && segment.len() < NO_STREAM_FLOOR
}
