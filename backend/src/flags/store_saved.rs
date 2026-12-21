//! The flag store's overrides, in a build with the `flag-overrides`
//! feature: the file they are saved in, the overrides a launch takes
//! before it settles, and a save for the next launch (see
//! [`crate::flags::overrides`]).

use std::sync::Arc;

use super::{FlagStore, Origin, Resolved};

/// The overrides file, and a lock so two saves cannot drop each
/// other's change.
pub(super) struct SavedOverrides {
    pub(super) path: std::path::PathBuf,
    pub(super) lock: tokio::sync::Mutex<()>,
}

/// Why an override could not be saved.
#[derive(Debug, PartialEq, Eq)]
pub enum SaveError {
    /// No flag is declared under that name.
    Undeclared,
    /// The store has no overrides file: no config directory.
    NoFile,
    /// The file could not be read for the overrides already in it, or
    /// could not be written.
    Write,
}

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
    pub fn adopt(&self, overrides: crate::flags::overrides::Overrides) -> bool {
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
    pub fn launch_overrides(&self) -> crate::flags::overrides::Overrides {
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
    pub fn saved_overrides(&self) -> crate::flags::overrides::Overrides {
        self.overrides_file()
            .map(|p| crate::flags::overrides::read(p, self.decls))
            .unwrap_or_default()
    }

    /// Save `name`'s override for the next launch (`None` removes it),
    /// and answer with every saved override. This launch's flags stay
    /// as they are.
    ///
    /// # Errors
    /// [`SaveError`]: no such flag, no file to save in, or a failed
    /// read or write.
    pub async fn save_override(
        &self,
        name: &str,
        value: Option<bool>,
    ) -> Result<crate::flags::overrides::Overrides, SaveError> {
        use crate::flags::overrides::{try_read, with_set, write};
        let saved = self.saved.as_deref().ok_or(SaveError::NoFile)?;
        let _held = saved.lock.lock().await;
        let failed = |e: std::io::Error| {
            tracing::warn!(error = %e, "could not save the flag overrides");
            SaveError::Write
        };
        let current = try_read(&saved.path, self.decls).map_err(failed)?;
        let next = with_set(self.decls, &current, name, value).ok_or(SaveError::Undeclared)?;
        write(&saved.path, &next).map_err(failed)?;
        Ok(next)
    }
}
