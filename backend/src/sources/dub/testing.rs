//! Stream files a test serves the dub check from: a playlist or a
//! segment per address, the same file for a source's sub and its dub
//! when the source serves one address for both.

use std::collections::HashMap;

use super::StreamFiles;
use crate::error::AniError;
use crate::sources::{Cx, SourceId};

/// Playlists and segments by address.
#[derive(Default)]
pub(crate) struct Files {
    text: HashMap<String, String>,
    bytes: HashMap<String, Vec<u8>>,
}

impl Files {
    /// `master` served at `url`, which plays at the 360 rendition of
    /// three segments under the same directory.
    pub(crate) fn copied_at(mut self, url: &str, master: &str) -> Self {
        let base = url.rsplit_once('/').map_or(url, |(dir, _)| dir);
        let base = format!("{base}/360/");
        self.text.insert(url.into(), master.into());
        self.text.insert(
            format!("{base}index.m3u8"),
            "#EXTM3U\n#EXTINF:10.0,\na.ts\n#EXTINF:10.0,\nb.ts\n#EXTINF:10.0,\nc.ts\n#EXT-X-ENDLIST\n"
                .into(),
        );
        for (name, fill) in [("a", 1u8), ("b", 2), ("c", 3)] {
            let mut packet = vec![0x47];
            packet.extend(std::iter::repeat_n(fill, 187));
            self.bytes.insert(format!("{base}{name}.ts"), packet);
        }
        self
    }

    /// [`Self::copied_at`] at the stream a scripted source serves for
    /// episode 1 (`crate::offer::run::fake::url_of`).
    pub(crate) fn copied(self, id: SourceId, master: &str) -> Self {
        self.copied_at(&crate::offer::run::fake::url_of(id, "1"), master)
    }

    /// `master` alone, at the stream a scripted source serves for
    /// episode 1.
    pub(crate) fn master(mut self, id: SourceId, master: &str) -> Self {
        self.text
            .insert(crate::offer::run::fake::url_of(id, "1"), master.into());
        self
    }
}

#[async_trait::async_trait]
impl StreamFiles for Files {
    async fn text(&self, _: &Cx, url: &str, _: Option<&str>) -> Result<(String, String), AniError> {
        self.text
            .get(url)
            .map(|body| (body.clone(), url.to_string()))
            .ok_or(AniError::Upstream { status: 404 })
    }

    async fn bytes(&self, _: &Cx, url: &str, _: Option<&str>) -> Result<Vec<u8>, AniError> {
        self.bytes.get(url).cloned().ok_or(AniError::Network)
    }
}
