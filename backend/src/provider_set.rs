//! The providers an app state walks, as one value: their order, one
//! admission gate each, and where each one's client points.
//!
//! Everything a walk needs to know about *which* providers exist
//! lives here rather than as a field per provider on `AppState`, so
//! adding a provider never adds a field that every constructor in the
//! tree has to name. It is:
//!
//! - a variant on [`ProviderId`] with its label, and its entry in
//!   [`ProviderId::ALL`] — gates are built from `ALL`, so a variant
//!   left out of it has none, and [`ProviderSet::gate`] panics on it.
//!   `provider_set_test.rs` matches every variant without a wildcard,
//!   which stops a new variant compiling until whoever adds it says
//!   there which list it belongs in;
//! - the source it is asked as in
//!   [`listing_provider`](crate::sources::registry::listing_provider),
//!   which gives it its place in [`ProviderSet::shipped`]'s order: the
//!   order is read off the registry of video sources
//!   ([`legacy_walk`](crate::sources::registry::legacy_walk));
//! - a client behind the [`Provider`](crate::scraper::provider::Provider)
//!   trait, and its arm in
//!   [`client_for`](crate::sources::registry::clients::client_for). The
//!   requests it builds from its own site are held to that origin
//!   ([`FetchRequest::held_to_origin`](crate::scraper::fetch::FetchRequest::held_to_origin)),
//!   and an answer from elsewhere is refused, as hianime's client does;
//! - the documents that name the shipped providers: the sites it
//!   contacts in `docs/PRIVACY.md`; `docs/architecture.md`'s data
//!   flow and its provider section; the bridge's list of APIs in
//!   `docs/title-resolution.md`; and `README.md`'s summary.
//!
//! Nothing else in the code names providers one by one: [`ProviderId::from_label`]
//! and [`ShowKey::parse`](crate::scraper::provider::ShowKey::parse)
//! walk every known id, so a new variant's label is recognised as soon
//! as it exists, in stored keys and in the keys the renderer hands
//! over whole (it names no provider itself). Its label
//! has to equal the identifier it serializes as, so a key's label and
//! a wire field name a provider the same way, which
//! `provider_set_test.rs` checks for every member of [`ProviderId::ALL`].
//!
//! A gate exists for every known id, not just the ordered ones, so a
//! change of order never leaves a walked provider without one.

use std::collections::HashMap;
use std::sync::Arc;

use crate::scraper::gate::ScraperGate;
use crate::scraper::provider::ProviderId;

/// The providers a state walks, in order, each with its own gate
/// and — for tests — the origin its client is pointed at instead of
/// the real site.
#[derive(Clone)]
pub struct ProviderSet {
    order: Vec<ProviderId>,
    /// Every provider the set was built with or has walked since,
    /// each once, in the order they first appeared.
    known: Vec<ProviderId>,
    gates: HashMap<ProviderId, Arc<ScraperGate>>,
    origins: HashMap<ProviderId, String>,
    /// Where each video source asked by number reads its site's pages
    /// instead of the real site ([`Self::site_origin`]). Empty in
    /// production.
    site_origins: HashMap<crate::sources::SourceId, String>,
    /// The pace each video source asked by number is asked at for
    /// cards' checks ([`Self::pacer`]): one per source, made the first
    /// time it is asked for and shared by every clone of the set.
    pacers: Pacers,
    /// Providers a test answers from tables in place of the site's
    /// client — keyed by the id each answers as.
    #[cfg(test)]
    stubs: HashMap<ProviderId, Arc<crate::scraper::table_provider::TableProvider>>,
    /// Sites a test stands in for the video sources asked by number,
    /// keyed by the source each stands in for. A test build asks no
    /// such source's real site.
    #[cfg(test)]
    sites: HashMap<crate::sources::SourceId, Arc<dyn crate::sources::by_number::site::Pages>>,
}

impl ProviderSet {
    /// The providers the app ships, in the order a walk asks them.
    #[must_use]
    pub fn shipped() -> Self {
        Self::listing(crate::sources::registry::legacy_walk())
    }

    /// A set walking `order`, with a fresh gate for every provider
    /// the build can name and no origin overrides. `order` is also
    /// what the set knows from the start ([`Self::known`]). A test
    /// lists the providers it stubs, so a stubbed outage cannot fall
    /// through to a real site.
    #[must_use]
    pub fn listing(order: Vec<ProviderId>) -> Self {
        let nameable = ProviderId::ALL.iter();
        #[cfg(test)]
        let nameable = nameable.chain(ProviderId::TEST);
        let gates = nameable
            .map(|id| (*id, Arc::new(ScraperGate::new())))
            .collect();
        let mut built_with = Vec::new();
        learn(&mut built_with, &order);
        Self {
            order,
            known: built_with,
            gates,
            origins: HashMap::new(),
            site_origins: HashMap::new(),
            pacers: Pacers::default(),
            #[cfg(test)]
            stubs: HashMap::new(),
            #[cfg(test)]
            sites: HashMap::new(),
        }
    }

    /// The set every unit test starts from: one provider, no
    /// overrides. A test that stubs an origin or orders two
    /// providers says so on top of it.
    #[cfg(test)]
    #[must_use]
    pub fn for_tests() -> Self {
        Self::listing(vec![Self::TEST_DEFAULT])
    }

    /// The provider a unit test walks unless it says otherwise: the
    /// one [`Self::for_tests`] orders, a table answers as by default,
    /// and a fixture row names when it is meant to be served.
    #[cfg(test)]
    pub const TEST_DEFAULT: ProviderId = ProviderId::TestA;

    /// The providers a walk runs against, in order — the next is
    /// asked only when the one before it was unreachable, refusing
    /// or broken (see `commands::providers`).
    #[must_use]
    pub fn order(&self) -> &[ProviderId] {
        &self.order
    }

    /// The providers this set knows: the ones it was built with, and
    /// any a later order put into the walk. Never fewer than are
    /// walked, and a provider taken out of the walk stays known. What
    /// a provider left in the user's stores is read against this
    /// ([`crate::retired_provider`]), so taking one out of the walk
    /// does not make its rows a retired provider's.
    ///
    /// It is what the set was told, not a list of every provider the
    /// build has: a set built without a provider does not know it, and
    /// the launch sweep then treats what that provider left as a
    /// retired provider's ([`crate::retired_provider`] says what of it
    /// goes). So a provider that is only switched off is taken out
    /// with [`Self::set_order`] from a set that was built with it,
    /// never by building the set without it. A shipped set is built with
    /// exactly the providers it walks. This is also a narrower list
    /// than the ids the build can name, which is the sense "known" has
    /// in the module docs above and in `ProviderId::known`.
    #[must_use]
    pub fn known(&self) -> &[ProviderId] {
        &self.known
    }

    /// Replace the walk order. Gates and origins are untouched, and
    /// no provider stops being known ([`Self::known`]).
    pub fn set_order(&mut self, order: Vec<ProviderId>) {
        learn(&mut self.known, &order);
        self.order = order;
    }

    /// The gate `provider`'s traffic is admitted through: it paces
    /// background probes and breaks the circuit on consecutive
    /// failures, so an outage on one provider never paces or refuses
    /// traffic to another.
    ///
    /// # Panics
    /// Never for a known id — every member of [`ProviderId::ALL`]
    /// has a gate from construction.
    #[must_use]
    pub fn gate(&self, provider: ProviderId) -> &ScraperGate {
        self.gates
            .get(&provider)
            .map(Arc::as_ref)
            .unwrap_or_else(|| unreachable!("a gate exists for every provider id"))
    }

    /// Where `provider`'s client points instead of the real site, when
    /// a test pointed it somewhere. `None` in production.
    #[must_use]
    pub fn origin(&self, provider: ProviderId) -> Option<&str> {
        self.origins.get(&provider).map(String::as_str)
    }

    /// Point `provider`'s client at `base` instead of the real site.
    pub fn set_origin(&mut self, provider: ProviderId, base: impl Into<String>) {
        self.origins.insert(provider, base.into());
    }

    /// Answer as `table` wherever the walk asks the provider it
    /// answers as, instead of building that provider's client. The
    /// state's gate still admits every request to it.
    #[cfg(test)]
    pub(crate) fn set_stub(&mut self, table: Arc<crate::scraper::table_provider::TableProvider>) {
        use crate::scraper::provider::Provider;
        self.stubs.insert(table.id(), table);
    }

    /// [`Self::set_stub`], chained.
    #[cfg(test)]
    #[must_use]
    pub(crate) fn with_stub(
        mut self,
        table: Arc<crate::scraper::table_provider::TableProvider>,
    ) -> Self {
        self.set_stub(table);
        self
    }

    /// The table registered for `provider`, when a test registered one.
    #[cfg(test)]
    #[must_use]
    pub(crate) fn stub(
        &self,
        provider: ProviderId,
    ) -> Option<Arc<crate::scraper::table_provider::TableProvider>> {
        self.stubs.get(&provider).cloned()
    }

    /// Ask `pages` wherever the source `id`, asked by number, would
    /// ask its site.
    #[cfg(test)]
    #[must_use]
    pub(crate) fn with_site(
        mut self,
        id: crate::sources::SourceId,
        pages: Arc<dyn crate::sources::by_number::site::Pages>,
    ) -> Self {
        self.sites.insert(id, pages);
        self
    }

    /// The site a test stood in for the source `id`, when it stood
    /// one in.
    #[cfg(test)]
    #[must_use]
    pub(crate) fn site(
        &self,
        id: crate::sources::SourceId,
    ) -> Option<Arc<dyn crate::sources::by_number::site::Pages>> {
        self.sites.get(&id).cloned()
    }

    /// The pace the video source `id` is asked at for cards' checks
    /// ([`crate::sources::by_number::pacer`]): the same pacer for
    /// every card of this set, whichever clone asks.
    #[must_use]
    pub fn pacer(
        &self,
        id: crate::sources::SourceId,
    ) -> Arc<crate::sources::by_number::pacer::Pacer> {
        let mut made = self
            .pacers
            .made
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        Arc::clone(made.entry(id).or_insert_with(|| {
            Arc::new(crate::sources::by_number::pacer::Pacer::new(
                self.pacers.spacing,
                self.pacers.budget,
            ))
        }))
    }

    /// Cards' checks paced `spacing` apart, each given `budget`, in
    /// place of the shipped pace: a test that is not about the pace
    /// waits on none.
    #[cfg(test)]
    #[must_use]
    pub(crate) fn with_card_pacing(
        mut self,
        spacing: std::time::Duration,
        budget: std::time::Duration,
    ) -> Self {
        self.pacers.spacing = spacing;
        self.pacers.budget = budget;
        self
    }

    /// Where the video source `id`, asked by number, reads its site's
    /// pages instead of the real site, when a test run stood a site in
    /// for it ([`crate::sources::registry::stand_in`]). `None` in
    /// production.
    #[must_use]
    pub fn site_origin(&self, id: crate::sources::SourceId) -> Option<&str> {
        self.site_origins.get(&id).map(String::as_str)
    }

    /// Read the video source `id`'s pages at `base` instead of its
    /// real site.
    #[must_use]
    pub fn with_site_origin(
        mut self,
        id: crate::sources::SourceId,
        base: impl Into<String>,
    ) -> Self {
        self.site_origins.insert(id, base.into());
        self
    }

    /// [`Self::set_origin`], chained.
    #[must_use]
    pub fn with_origin(mut self, provider: ProviderId, base: impl Into<String>) -> Self {
        self.set_origin(provider, base);
        self
    }
}

/// The pacers of a set, by source, and the pace they are made with.
#[derive(Clone)]
struct Pacers {
    made: Arc<
        std::sync::Mutex<
            HashMap<crate::sources::SourceId, Arc<crate::sources::by_number::pacer::Pacer>>,
        >,
    >,
    spacing: std::time::Duration,
    budget: std::time::Duration,
}

impl Default for Pacers {
    fn default() -> Self {
        Self {
            made: Arc::default(),
            spacing: crate::sources::by_number::pacer::CARD_SPACING,
            budget: crate::sources::by_number::pacer::CARD_BUDGET,
        }
    }
}

/// Add to `known` each of `providers` it does not hold yet, keeping
/// what it holds where it is.
fn learn(known: &mut Vec<ProviderId>, providers: &[ProviderId]) {
    for provider in providers {
        if !known.contains(provider) {
            known.push(*provider);
        }
    }
}

#[cfg(test)]
#[path = "provider_set_test.rs"]
mod tests;

#[cfg(test)]
#[path = "provider_set_prop_test.rs"]
mod prop_tests;
