//! The sources' sites, as their descriptors declare them: each site is
//! one source's alone, and the code outside the sources does not name
//! one.
//!
//! The list the end-to-end check of which hosts the app tries reads
//! (`electron/e2e/flags/video_sources_site_hosts.spec.ts`, through
//! `GET /api/sources`) is the descriptors' `sites`. For that list to be
//! what decides which hosts the app reaches, a site must belong to one
//! source, be written as a host, and be named nowhere but in the
//! sources' own code: the descriptors under `backend/src/sources/` and
//! the site clients under `backend/src/scraper/`.
//!
//! The second check reads the sites from the descriptors, then asks of
//! each file it covers whether the file's text holds a site's name: a
//! substring found or not, wherever it sits (code, comment, string).
//! It covers every file under `backend/src` outside those two trees
//! and under `backend/migrations`, which the binary embeds; every file
//! under `frontend/src`, `frontend/messages` (the copy the generated
//! messages are made from) and `frontend/static`; and the Electron
//! shell's packaged code (`electron/main.js`, `electron/preload.js`,
//! `electron/oauth-server.js`, `electron/lib/` and `electron/splash/`).
//! A file it covers that cannot be read fails it. Test code that sits
//! in those trees without a test's name is read like the rest, for
//! example the backend's `#[cfg(test)]` modules inside files of other
//! names, `flags/test_decls.rs`, `frontend/src/lib/testing/`, and the
//! e2e harness under `electron/lib/` (`e2e-*.cjs`), which ships.
//! It does not cover:
//! - test code by its name or its folder, which names sites to stand
//!   them in: files named `*_test.rs`, `*_test_support.rs`, `*.test.*`
//!   or `*.spec.*`, the renderer's fakes under `frontend/src/test/` and
//!   the shell's fixtures under `electron/lib/fixtures/` (the trees
//!   `backend/tests/`, `frontend/tests/` and `electron/e2e/` are not
//!   walked);
//! - the renderer's generated messages (`frontend/src/lib/paraglide/`)
//!   and anything under a `node_modules` folder;
//! - a link inside a walked tree, to a file or a folder, which is not
//!   followed (a listed file or tree that is itself a link is);
//! - a site's name assembled at run time, or spelled otherwise (an
//!   address with a port, a mirror's numbered host);
//! - the hosts a play reaches through a site's answer, which no
//!   descriptor declares (a stream's delivery network, an embed host
//!   a listing names);
//! - tools, workflows and the docs, where a site's name belongs.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use super::*;

#[test]
fn each_site_is_a_host_one_source_declares() {
    let mut owners: BTreeMap<&str, Vec<SourceId>> = BTreeMap::new();
    for descriptor in descriptors() {
        assert!(
            !descriptor.sites.is_empty(),
            "{:?} declares no site",
            descriptor.id
        );
        for site in descriptor.sites {
            let parsed = url::Url::parse(&format!("https://{site}/"))
                .unwrap_or_else(|e| panic!("{site} is not a host: {e}"));
            assert_eq!(
                parsed.host_str(),
                Some(*site),
                "{site} is written as a host, lower-case, with no scheme, port or path"
            );
            owners.entry(site).or_default().push(descriptor.id);
        }
    }
    let shared: Vec<_> = owners.iter().filter(|(_, ids)| ids.len() > 1).collect();
    assert!(
        shared.is_empty(),
        "a site more than one source declares: {shared:?}"
    );
}

/// The repository's root, from the backend's manifest directory.
fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("the backend sits in the repository")
        .to_path_buf()
}

/// Whether the file at `relative` (from the repository's root, by its
/// components) is test code.
fn is_test_code(relative: &Path) -> bool {
    let name = relative
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default();
    let parts: Vec<&str> = relative.iter().filter_map(|p| p.to_str()).collect();
    name.ends_with("_test.rs")
        || name.ends_with("_test_support.rs")
        || name.contains(".test.")
        || name.contains(".spec.")
        || parts.starts_with(&["frontend", "src", "test"])
        || parts.starts_with(&["electron", "lib", "fixtures"])
}

/// Whether `relative` is what installs and builds leave.
fn is_generated(relative: &Path) -> bool {
    let parts: Vec<&str> = relative.iter().filter_map(|p| p.to_str()).collect();
    parts.contains(&"node_modules") || parts.starts_with(&["frontend", "src", "lib", "paraglide"])
}

/// Whether `relative` is under the sources' own code.
fn is_sources_code(relative: &Path) -> bool {
    let parts: Vec<&str> = relative.iter().filter_map(|p| p.to_str()).collect();
    parts.starts_with(&["backend", "src", "sources"])
        || parts.starts_with(&["backend", "src", "scraper"])
}

/// Every file under `dir`, links left out.
fn files_under(dir: &Path, out: &mut Vec<PathBuf>) {
    let entries =
        std::fs::read_dir(dir).unwrap_or_else(|e| panic!("{} cannot be read: {e}", dir.display()));
    for entry in entries {
        let entry = entry.unwrap_or_else(|e| panic!("{} cannot be read: {e}", dir.display()));
        let path = entry.path();
        let kind = entry
            .file_type()
            .unwrap_or_else(|e| panic!("{} cannot be read: {e}", path.display()));
        if kind.is_dir() {
            files_under(&path, out);
        } else if kind.is_file() {
            out.push(path);
        }
    }
}

#[test]
fn no_code_outside_the_sources_names_a_site() {
    let root = repo_root();
    let sites: Vec<&str> = descriptors()
        .flat_map(|d| d.sites.iter().copied())
        .collect();
    assert!(!sites.is_empty(), "the sources declare no site");

    let mut files = Vec::new();
    for tree in [
        "backend/src",
        "backend/migrations",
        "frontend/src",
        "frontend/messages",
        "frontend/static",
        "electron/lib",
        "electron/splash",
    ] {
        files_under(&root.join(tree), &mut files);
    }
    for file in [
        "electron/main.js",
        "electron/preload.js",
        "electron/oauth-server.js",
    ] {
        files.push(root.join(file));
    }

    let mut covered = 0;
    let mut naming = Vec::new();
    for path in &files {
        let relative = path.strip_prefix(&root).expect("under the root");
        if is_generated(relative) || is_test_code(relative) || is_sources_code(relative) {
            continue;
        }
        let bytes = std::fs::read(path)
            .unwrap_or_else(|e| panic!("{} cannot be read: {e}", relative.display()));
        covered += 1;
        for site in &sites {
            if bytes.windows(site.len()).any(|w| w == site.as_bytes()) {
                naming.push(format!("{} names {site}", relative.display()));
            }
        }
    }
    assert!(
        covered > 100,
        "the check read {covered} files: the trees were not found"
    );
    assert!(
        naming.is_empty(),
        "code outside the sources names a source's site. A site is named in its \
         descriptor and its client; the rest asks the registry:\n  {}",
        naming.join("\n  ")
    );
}
