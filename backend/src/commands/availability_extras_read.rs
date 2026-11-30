//! The extras read itself ([`super::availability_extras`]): hianime's
//! pick for the show, its listing's extras written into the row in
//! place. Split from `availability_extras` so each file stays inside
//! the complexity ratchet's per-file bar.

use crate::app::AppState;
use crate::commands::availability::{cache_key, AvailabilityArgs, AvailabilityResponse};
use crate::scraper::provider::ProviderId;

/// Read the show's extras from hianime's listing and write them to its
/// row, when the row still stands positive with its extras unread. A
/// listing with no extras, and hianime answering that it has no such
/// show, write none, read, for the row's own lifetime. A failed read,
/// or a pick past Kitsu's count whose rows were not read, writes
/// nothing.
pub(super) async fn read(state: &AppState, args: &AvailabilityArgs, mode: &str) {
    let Some(id) = args.kitsu_id.as_deref() else {
        return;
    };
    let at_start = crate::commands::availability::RowAtStart::read(state, Some(id), mode).await;
    let route = crate::direct_route::Route::without_direct(state);
    let tail = super::kitsu_tail::KitsuTail::for_entry(state, Some(id));
    let recorder = crate::commands::listing_tags::Recorder::new(state);
    let mut attempt = ExtrasAttempt {
        args,
        tail: tail
            .as_ref()
            .map(|t| t as &dyn super::play_native_appended::TailSource),
        heard: &recorder,
    };
    let picked = crate::commands::providers::run_from(
        state,
        &route,
        None,
        crate::scraper::gate::ScrapePriority::Interactive,
        &mut attempt,
    )
    .await;
    let (extras, versions) = match picked {
        // A pick whose rows past Kitsu's count were not read cannot
        // vouch for the extras among them.
        Ok(attempted) if attempted.value.unread_past.is_some() => return,
        Ok(attempted) => (
            crate::commands::play_native_numbering::extra_episode_tags(&attempted.value.episodes),
            crate::commands::play_native_versions::named_versions(
                attempted.provider,
                &attempted.value,
            )
            .0,
        ),
        // hianime answered that it has no such show, so no extras for
        // it: a reading, kept for the row's own lifetime.
        Err(ne) if ne.clean_miss => (Vec::new(), Vec::new()),
        // A read that failed says nothing; the next check asks again.
        Err(_) => return,
    };
    let key = cache_key(id, mode);
    crate::commands::availability_refresh::with_row_if_ours(
        &state.availability_refreshes,
        &key,
        at_start.generation,
        false,
        || write_extras(state, &key, &extras, versions),
    )
    .await;
}

/// How many times [`write_extras`] reads a row changed under it again.
const ATTEMPTS: usize = 3;

/// `extras` written into the row at `key` in place, when it still
/// stands positive with its extras unread, beside the `versions`
/// hianime lists when the row names none: its window and every other
/// field kept, and no fresh positive counted, since the read proves
/// nothing about whether the show is carried.
fn write_extras(
    state: &AppState,
    key: &str,
    extras: &[String],
    versions: Vec<crate::commands::play_native_versions::VersionInfo>,
) {
    for _ in 0..ATTEMPTS {
        let Ok(Some(seen)) = crate::cache::meta_cache_row(&state.cache_pool, key) else {
            return;
        };
        let Some(stood) = serde_json::from_str::<AvailabilityResponse>(&seen.body)
            .ok()
            .filter(|r| r.available && r.extras_unread)
        else {
            return;
        };
        let versions = if stood.versions.is_empty() {
            versions.clone()
        } else {
            stood.versions.clone()
        };
        let Ok(body) = serde_json::to_string(&AvailabilityResponse {
            extra_episodes: extras.to_vec(),
            extras_unread: false,
            extras_unreachable: false,
            versions,
            ..stood
        }) else {
            return;
        };
        if !matches!(
            crate::cache::meta_cache_rebody(&state.cache_pool, key, &seen, &body),
            Ok(false)
        ) {
            return;
        }
    }
}

/// The pick alone, as a walk the runner can move between providers:
/// the listing is what names the extras.
struct ExtrasAttempt<'r> {
    args: &'r AvailabilityArgs,
    tail: Option<&'r dyn super::play_native_appended::TailSource>,
    heard: &'r dyn crate::commands::listing_tags::ListingSink,
}

#[async_trait::async_trait]
impl crate::commands::providers::Attempt for ExtrasAttempt<'_> {
    type Output = crate::commands::play_native::PickedShow;

    async fn run(
        &mut self,
        provider: &dyn crate::scraper::provider::Provider,
    ) -> std::result::Result<Self::Output, crate::commands::play_native_resolve::NativeError> {
        super::play_native_walk::pick_native_walk_heard(
            provider,
            &self.args.title,
            &self.args.alt_titles,
            self.args.episode_count,
            self.args.year,
            self.args.subtype.as_deref(),
            self.tail,
            Some(self.heard),
        )
        .await
    }

    fn missed_by(&mut self, _provider: ProviderId) {}
}
