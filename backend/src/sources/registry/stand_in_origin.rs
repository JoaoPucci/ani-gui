//! What a stand-in's origin must be: plain http on this machine.

/// `origin` as the origin a stand-in is asked at, when it is a plain
/// http origin on this machine: scheme `http`, a loopback host
/// (`127.0.0.1`, `[::1]` or `localhost`), no user, path, query or
/// fragment beyond a trailing slash.
pub(super) fn loopback_origin(origin: &str) -> Result<String, String> {
    let refused = |why: &str| Err(format!("{origin:?} {why}"));
    let Ok(url) = url::Url::parse(origin) else {
        return refused("is not an origin");
    };
    if url.scheme() != "http" {
        return refused("is not plain http");
    }
    let on_this_machine = match url.host() {
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        Some(url::Host::Domain(name)) => name.eq_ignore_ascii_case("localhost"),
        None => false,
    };
    if !on_this_machine {
        return refused("is not on this machine");
    }
    if !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return refused("carries more than an origin");
    }
    Ok(url.origin().ascii_serialization())
}
