//! Airing route — `GET /api/kitsu/airing/:kitsu_id` returns the
//! show's [`AiringStatus`] so the detail page can grey out unaired
//! episode tiles. Split from `api/mod.rs` (like `api/account.rs`) to
//! keep that file under the CRAP ratchet ceiling.

use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::routing::get;
use axum::{Json, Router};

use crate::app::AppState;
use crate::error::AniError;
use crate::meta::anilist_airing::AiringStatus;

/// Mount the airing route. Called from
/// [`crate::api::build_api_router`].
pub fn router() -> Router<Arc<AppState>> {
    Router::new().route("/api/kitsu/airing/:kitsu_id", get(get_airing))
}

/// `?refresh=true` skips the cached row — sent only by a click on a
/// tile the row calls unaired.
#[derive(serde::Deserialize)]
struct AiringQuery {
    #[serde(default)]
    refresh: bool,
}

async fn get_airing(
    State(state): State<Arc<AppState>>,
    Path(kitsu_id): Path<String>,
    Query(q): Query<AiringQuery>,
) -> Result<Json<AiringStatus>, AniError> {
    let kitsu_id = crate::kitsu_id::require(&kitsu_id)?;
    let status = if q.refresh {
        crate::commands::airing::airing_refresh(&state, kitsu_id).await?
    } else {
        crate::commands::airing::airing_get(&state, kitsu_id).await?
    };
    Ok(Json(status))
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use tower::ServiceExt;

    use crate::cache::meta_cache_put;

    /// Minimal AppState with an in-memory cache; the route test seeds
    /// the airing cache row so no network is involved.
    fn test_state() -> crate::scratch::Scratch<std::sync::Arc<crate::app::AppState>> {
        use std::sync::Arc;
        let dirs = crate::scratch::dir();
        let state = Arc::new(crate::app::AppState {
            secret: crate::proxy::AppSecret::random(),
            sessions: crate::proxy::SessionTable::new(),
            proxy_http: reqwest::Client::new(),
            host_budget: crate::proxy::host_budget::HostBudget::fresh(),
            meta_http: reqwest::Client::new(),
            proxy_origin: crate::proxy::ProxyOrigin::new("127.0.0.1", 12_345),
            bundled_bin: None,
            legacy_sweep: crate::legacy_script::SweepReport::default(),
            history_path: dirs.history(),
            providers: crate::provider_set::ProviderSet::for_tests(),
            image_cache_dir: dirs.images(),
            cache_pool: crate::cache::open_in_memory().expect("in-mem pool"),
            kitsu: crate::meta::kitsu::KitsuClient::with_base(
                reqwest::Client::new(),
                "http://127.0.0.1:1",
            ),
            config_path: dirs.config(),
            state_dir: dirs.state(),
            internal_secret: crate::account::InternalSecret::random(),
            mal_refresh: crate::meta::mal_user::MalRefreshState::new(),
            account_write_locks: crate::commands::account::AccountWriteLocks::new(),
            availability_refreshes:
                crate::commands::availability_refresh::AvailabilityRefreshes::new(),
            ids_reads: crate::commands::IdsReads::new(),
            detail_reads: crate::commands::DetailReads::new(),
            fill_lookups: crate::commands::FillLookups::new(),
            flags: crate::flags::FlagStore::fixed(crate::flags::DECLARED),
        });
        dirs.hold(state)
    }

    #[tokio::test]
    async fn airing_route_serves_the_cached_status() {
        let state = test_state();
        meta_cache_put(
            &state.cache_pool,
            "airing:v2:50551",
            r#"{"aired":2,"next_episode":3,"next_airing_at":1784215800}"#,
            3600,
        )
        .expect("seed cache");
        let router = crate::api::test_router(state.clone());
        let r = router
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/kitsu/airing/50551")
                    .body(Body::empty())
                    .expect("req"),
            )
            .await
            .expect("oneshot");
        assert_eq!(r.status(), StatusCode::OK);
        let body = axum::body::to_bytes(r.into_body(), 64 * 1024)
            .await
            .expect("body");
        let got: crate::meta::anilist_airing::AiringStatus =
            serde_json::from_slice(&body).expect("parses");
        assert_eq!(got.aired, Some(2));
        assert_eq!(got.next_episode, Some(3));
        assert_eq!(got.next_airing_at, Some(1_784_215_800));
    }
}
