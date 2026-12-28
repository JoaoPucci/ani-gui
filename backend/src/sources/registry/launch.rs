//! The providers a launch walks: the shipped set, or in a test run of
//! a `test-run-key` build, every source's site stood in.

/// The providers a launch walks: the shipped set
/// ([`crate::provider_set::ProviderSet::shipped`]), and, in a test
/// run (`unattended` is `1`) of a backend built with the
/// `test-run-key` feature, every source's site stood in at the
/// loopback origin `named` gives it ([`super::stand_in`]). A release is built
/// without the feature, and asks every source at its own site whatever
/// it is handed.
///
/// # Panics
/// In a test run of a `test-run-key` build, when `named` names
/// stand-ins that do not read: such a run would otherwise test the
/// real sites.
#[must_use]
pub fn launch_providers_of(
    unattended: Option<&std::ffi::OsStr>,
    named: Option<&std::ffi::OsStr>,
) -> crate::provider_set::ProviderSet {
    let shipped = crate::provider_set::ProviderSet::shipped();
    #[cfg(feature = "test-run-key")]
    if let Some(read) = super::stand_in::of_test_run(unattended, named) {
        let stand_ins = read.unwrap_or_else(|e| panic!("{}: {e}", super::stand_in::ENV));
        return super::stand_in::pointed(shipped, &stand_ins);
    }
    #[cfg(not(feature = "test-run-key"))]
    let _ = (unattended, named);
    shipped
}

/// The providers this launch walks ([`launch_providers_of`]), from
/// its environment. Only a `test-run-key` build reads the stand-ins'
/// variable.
#[must_use]
pub fn launch_providers() -> crate::provider_set::ProviderSet {
    #[cfg(feature = "test-run-key")]
    {
        let unattended = std::env::var_os(crate::flags::launch::UNATTENDED_ENV);
        let named = std::env::var_os(super::stand_in::ENV);
        launch_providers_of(unattended.as_deref(), named.as_deref())
    }
    #[cfg(not(feature = "test-run-key"))]
    launch_providers_of(None, None)
}
