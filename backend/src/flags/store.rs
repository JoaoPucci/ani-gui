//! What the rest of the backend reads.
//!
//! The flags are decided once per launch and never change after that.
//! The store starts pending, at the built-in defaults, and is settled
//! exactly once — by the launch refresh (see [`super::refresh`]) or by
//! the test run's own file (see [`super::launch`]) — and every later
//! attempt to settle it is refused. A feature reads the flags through
//! [`FlagStore::settled`], which waits for that one decision, and so
//! never sees a value it will later see change.
//!
//! [`FlagStore::current`] does not wait and is for diagnostics only:
//! before the store settles it answers with the defaults, which a
//! feature must not act on.
//!
//! In a build with the `flag-overrides` feature the store also holds
//! the overrides the launch read ([`FlagStore::adopt`]), and lays them
//! over the flags when it settles: what every reader gets is the
//! decided flags with the overrides in force, and [`FlagStore::base`]
//! what they would have been without. Saving an override
//! ([`FlagStore::save_override`]) writes the file for the next launch
//! and changes nothing in this one.

use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tokio::sync::watch;

use super::decl::FlagDecl;
use super::resolve::{resolve, Document, Resolved};

/// How long the launch waits for the flags file before deciding
/// without it. The app's first page waits behind this, so it is
/// short; the fetch itself goes on past it (see
/// [`super::refresh`]).
pub const SETTLE_CAP: Duration = Duration::from_secs(2);

/// The longest [`FlagStore::settled`] waits. Past it the store
/// settles at the defaults itself: a refresh that never decides
/// (its cache read hung, its task never ran) cannot hold up a
/// reader, and cannot change a value one has already seen.
pub const SETTLE_LIMIT: Duration = Duration::from_secs(SETTLE_CAP.as_secs() + 1);

/// Where the launch's flags came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Origin {
    /// Not decided yet.
    Pending,
    /// The file, fetched within the cap.
    File,
    /// The cached copy, the file not arriving within the cap.
    Cache,
    /// The built-in defaults: no file within the cap and no fresh
    /// cache, or a store no refresh fills.
    Defaults,
    /// A test run's own file, or the defaults when it gave none.
    Test,
    /// One flag's Debug page override, which beat whatever decided the
    /// rest. Only [`FlagStore::origin_of`] names it, and only in a build
    /// with the `flag-overrides` feature.
    Override,
}

impl Origin {
    /// The name the route and the log use.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::File => "file",
            Self::Cache => "cache",
            Self::Defaults => "defaults",
            Self::Test => "test",
            Self::Override => "override",
        }
    }
}

#[derive(Debug, Clone)]
struct Snapshot {
    flags: Resolved,
    origin: Origin,
    /// The flags as decided, before the overrides.
    #[cfg(feature = "flag-overrides")]
    base: Resolved,
    /// The overrides the launch read, laid over `base` when it settles.
    #[cfg(feature = "flag-overrides")]
    overrides: super::overrides::Overrides,
}

/// The launch's flags, shared by every handler.
#[derive(Clone)]
pub struct FlagStore {
    decls: &'static [FlagDecl],
    tx: Arc<watch::Sender<Snapshot>>,
    /// Where the overrides are saved, and the lock their writes take.
    #[cfg(feature = "flag-overrides")]
    saved: Option<Arc<SavedOverrides>>,
}

/// The overrides file, and a lock so two saves cannot drop each
/// other's change.
#[cfg(feature = "flag-overrides")]
struct SavedOverrides {
    path: std::path::PathBuf,
    lock: tokio::sync::Mutex<()>,
}

/// Why an override could not be saved.
#[cfg(feature = "flag-overrides")]
#[derive(Debug, PartialEq, Eq)]
pub enum SaveError {
    /// No flag is declared under that name.
    Undeclared,
    /// The store has no overrides file: no config directory.
    NoFile,
    /// The file could not be written.
    Write,
}

impl FlagStore {
    /// A store at the defaults, waiting for the launch to settle it.
    #[must_use]
    pub fn pending(decls: &'static [FlagDecl]) -> Self {
        Self::with(decls, Origin::Pending)
    }

    /// A store settled at the defaults; for a state nothing fills.
    #[must_use]
    pub fn fixed(decls: &'static [FlagDecl]) -> Self {
        Self::with(decls, Origin::Defaults)
    }

    fn with(decls: &'static [FlagDecl], origin: Origin) -> Self {
        let (tx, _rx) = watch::channel(Snapshot {
            flags: resolve(decls, None),
            origin,
            #[cfg(feature = "flag-overrides")]
            base: resolve(decls, None),
            #[cfg(feature = "flag-overrides")]
            overrides: super::overrides::Overrides::new(),
        });
        Self {
            decls,
            tx: Arc::new(tx),
            #[cfg(feature = "flag-overrides")]
            saved: None,
        }
    }

    /// The flags this build declares.
    #[must_use]
    pub fn decls(&self) -> &'static [FlagDecl] {
        self.decls
    }

    /// The flags as they stand, settled or not. Diagnostics only: a
    /// feature reads [`FlagStore::settled`].
    #[must_use]
    pub fn current(&self) -> Resolved {
        self.tx.borrow().flags.clone()
    }

    /// Where the flags came from; [`Origin::Pending`] until settled.
    #[must_use]
    pub fn origin(&self) -> Origin {
        self.tx.borrow().origin
    }

    /// Where `decl`'s value came from: [`Origin::Override`] when the
    /// launch's overrides set it, and [`FlagStore::origin`] otherwise.
    #[must_use]
    pub fn origin_of(&self, decl: &FlagDecl) -> Origin {
        let snap = self.tx.borrow();
        #[cfg(feature = "flag-overrides")]
        if snap.origin != Origin::Pending && snap.overrides.contains_key(decl.name) {
            return Origin::Override;
        }
        #[cfg(not(feature = "flag-overrides"))]
        let _ = decl;
        snap.origin
    }

    /// Whether the launch's flags are decided.
    #[must_use]
    pub fn is_settled(&self) -> bool {
        self.origin() != Origin::Pending
    }

    /// The launch's flags, once decided. Waits at most
    /// [`SETTLE_LIMIT`]; past it, settles the store at the defaults
    /// and answers with those.
    pub async fn settled(&self) -> Resolved {
        let mut rx = self.tx.subscribe();
        let wait = rx.wait_for(|s| s.origin != Origin::Pending);
        if tokio::time::timeout(SETTLE_LIMIT, wait).await.is_err() {
            self.settle(None, Origin::Defaults);
        }
        self.current()
    }

    /// Wait, without a limit, until the flags are decided.
    #[cfg(test)]
    pub(crate) async fn decided(&self) {
        let mut rx = self.tx.subscribe();
        let _ = rx.wait_for(|s| s.origin != Origin::Pending).await;
    }

    /// Decide the launch's flags from `doc`, unless they are decided
    /// already. Returns whether this call decided them.
    pub(crate) fn settle(&self, doc: Option<&Document>, origin: Origin) -> bool {
        let decided = resolve(self.decls, doc);
        let decls = self.decls;
        self.tx.send_if_modified(|snap| {
            if snap.origin != Origin::Pending {
                return false;
            }
            #[cfg(feature = "flag-overrides")]
            {
                snap.flags = super::overrides::apply(&decided, decls, &snap.overrides);
                snap.base = decided;
            }
            #[cfg(not(feature = "flag-overrides"))]
            {
                let _ = decls;
                snap.flags = decided;
            }
            snap.origin = origin;
            true
        })
    }
}

/// The overrides: only in a build with the `flag-overrides` feature.
#[cfg(feature = "flag-overrides")]
impl FlagStore {
    /// This store, saving its overrides at `path`.
    #[must_use]
    pub fn with_overrides_file(mut self, path: Option<std::path::PathBuf>) -> Self {
        self.saved = path.map(|path| {
            Arc::new(SavedOverrides {
                path,
                lock: tokio::sync::Mutex::new(()),
            })
        });
        self
    }

    /// Where the overrides are saved, when there is a config directory.
    #[must_use]
    pub fn overrides_file(&self) -> Option<&std::path::Path> {
        self.saved.as_deref().map(|s| s.path.as_path())
    }

    /// Take the launch's overrides, to lay over the flags when they
    /// settle. Refused once they have: an override never changes a
    /// launch's flags after a reader may have seen them.
    pub fn adopt(&self, overrides: super::overrides::Overrides) -> bool {
        self.tx.send_if_modified(|snap| {
            if snap.origin != Origin::Pending {
                return false;
            }
            snap.overrides = overrides;
            true
        })
    }

    /// The overrides this launch's flags were settled with.
    #[must_use]
    pub fn launch_overrides(&self) -> super::overrides::Overrides {
        self.tx.borrow().overrides.clone()
    }

    /// The flags as decided, without the overrides: what Default on
    /// the Debug page gives.
    #[must_use]
    pub fn base(&self) -> Resolved {
        self.tx.borrow().base.clone()
    }

    /// The overrides saved for the next launch.
    #[must_use]
    pub fn saved_overrides(&self) -> super::overrides::Overrides {
        self.overrides_file()
            .map(|p| super::overrides::read(p, self.decls))
            .unwrap_or_default()
    }

    /// Save `name`'s override for the next launch (`None` removes it),
    /// and answer with every saved override. This launch's flags stay
    /// as they are.
    ///
    /// # Errors
    /// [`SaveError`]: no such flag, no file to save in, or a failed
    /// write.
    pub async fn save_override(
        &self,
        name: &str,
        value: Option<bool>,
    ) -> Result<super::overrides::Overrides, SaveError> {
        use super::overrides::{read, with_set, write};
        let saved = self.saved.as_deref().ok_or(SaveError::NoFile)?;
        let _held = saved.lock.lock().await;
        let current = read(&saved.path, self.decls);
        let next = with_set(self.decls, &current, name, value).ok_or(SaveError::Undeclared)?;
        write(&saved.path, &next).map_err(|e| {
            tracing::warn!(error = %e, "could not save the flag overrides");
            SaveError::Write
        })?;
        Ok(next)
    }
}

#[cfg(test)]
#[path = "store_test.rs"]
mod tests;

#[cfg(all(test, feature = "flag-overrides"))]
#[path = "store_overrides_test.rs"]
mod overrides_tests;
