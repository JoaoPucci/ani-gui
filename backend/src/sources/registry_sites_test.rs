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
//! It covers the backend's production Rust under `backend/src` outside
//! those two trees, the renderer's code under `frontend/src`, and the
//! Electron shell's code (`electron/main.js`, `electron/preload.js`,
//! and `electron/lib/`). It does not cover:
//! - test code, which names sites to stand them in: files named
//!   `*_test.rs`, `*.test.*` or `*.spec.*`, `backend/tests/`,
//!   `frontend/tests/` and `electron/e2e/`;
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
        || name.contains(".test.")
        || name.contains(".spec.")
        || parts.starts_with(&["backend", "tests"])
        || parts.starts_with(&["frontend", "tests"])
        || parts.starts_with(&["electron", "e2e"])
}

/// Whether `relative` is under the sources' own code.
fn is_sources_code(relative: &Path) -> bool {
    let parts: Vec<&str> = relative.iter().filter_map(|p| p.to_str()).collect();
    parts.starts_with(&["backend", "src", "sources"])
        || parts.starts_with(&["backend", "src", "scraper"])
}

/// Every file under `dir`, skipping what installs and builds leave.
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
            let name = entry.file_name();
            if name == "node_modules" || name == "paraglide" {
                continue;
            }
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
    for tree in ["backend/src", "frontend/src", "electron/lib"] {
        files_under(&root.join(tree), &mut files);
    }
    for file in ["electron/main.js", "electron/preload.js"] {
        files.push(root.join(file));
    }

    let mut covered = 0;
    let mut naming = Vec::new();
    for path in &files {
        let relative = path.strip_prefix(&root).expect("under the root");
        if is_test_code(relative) || is_sources_code(relative) {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(path) else {
            // A file that is not text holds no code.
            continue;
        };
        covered += 1;
        for site in &sites {
            if text.contains(site) {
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
