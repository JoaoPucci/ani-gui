//! The image cache's write, in the situations every whole-file writer
//! is tested in ([`crate::whole_file_cases`]).

use super::*;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

use crate::whole_file_cases as cases;

const BODY: &[u8] = b"\xff\xd8\xff\xe0 a poster";

/// A server answering `/b.jpg` with [`BODY`], the image's URL on it,
/// and where the cache keeps that image under `cache_dir`.
async fn served(cache_dir: &Path) -> (MockServer, String, PathBuf) {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/b.jpg"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(BODY.to_vec()))
        .mount(&server)
        .await;
    let url = format!("{}/b.jpg", server.uri());
    let on_disk = disk_path(cache_dir, &hash_url(&url), "jpg");
    (server, url, on_disk)
}

async fn fetch(cache_dir: &Path, url: &str) -> Result<(Vec<u8>, &'static str)> {
    fetch_and_store(&reqwest::Client::new(), cache_dir, url).await
}

#[tokio::test]
async fn an_image_write_that_fails_leaves_no_temporary_file_behind() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (_server, url, on_disk) = served(dir.path()).await;
    cases::folder_at(&on_disk);

    assert!(matches!(fetch(dir.path(), &url).await, Err(AniError::Io)));

    assert!(!cases::sidecar(&on_disk, ".tmp").exists());
}

#[tokio::test]
async fn a_read_only_temporary_file_an_earlier_write_left_does_not_block_the_image() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (_server, url, on_disk) = served(dir.path()).await;
    cases::stale_read_only(&cases::sidecar(&on_disk, ".tmp"));

    fetch(dir.path(), &url).await.expect("stored");

    assert_eq!(std::fs::read(&on_disk).expect("read"), BODY);
    assert!(!cases::sidecar(&on_disk, ".tmp").exists());
}

#[cfg(unix)]
#[tokio::test]
async fn a_read_only_image_is_replaced_where_unix_allows_it() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (_server, url, on_disk) = served(dir.path()).await;
    std::fs::create_dir_all(on_disk.parent().expect("bucket")).expect("mkdir");
    std::fs::write(&on_disk, b"older").expect("older");
    cases::read_only(&on_disk);

    fetch(dir.path(), &url).await.expect("stored");

    assert_eq!(std::fs::read(&on_disk).expect("read"), BODY);
}

#[cfg(windows)]
#[tokio::test]
async fn a_read_only_image_is_refused_and_kept() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (_server, url, on_disk) = served(dir.path()).await;
    std::fs::create_dir_all(on_disk.parent().expect("bucket")).expect("mkdir");
    std::fs::write(&on_disk, b"older").expect("older");
    cases::read_only(&on_disk);

    assert!(matches!(fetch(dir.path(), &url).await, Err(AniError::Io)));

    assert_eq!(std::fs::read(&on_disk).expect("read"), b"older");
    assert!(cases::is_read_only(&on_disk));
    assert!(!cases::sidecar(&on_disk, ".tmp").exists());
    cases::writable_again(&on_disk);
}
