//! A proxy on this machine's loopback that refuses every request sent
//! to it and remembers each one.
//!
//! A test that tolerates a failed request passes whether the request
//! was refused or answered, so refusing the network does not make such
//! a test fail; it only makes the request fail. Recording the request is
//! what turns it into a failure: the run that made one is reported, and
//! the test that sent it can be found and given what it was reading.
//!
//! What it sees is what honours the proxy variables of the environment
//! it hands over ([`Guard::env`]): reqwest clients built without
//! `no_proxy()`, and programs such as curl that read the same
//! variables. A client built with `no_proxy()`, a process started with
//! a cleared environment, and a bare socket or name lookup go around
//! it, and nothing here notices them.

use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::sync::mpsc;
use std::thread::{self, JoinHandle};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// The hosts a request may still reach directly: this machine, where
/// the tests stand up their own servers.
pub const LOOPBACK: &str = "127.0.0.1,localhost,::1";

/// How long a connection has to send its request line before it is
/// recorded without one.
const READ_LIMIT: Duration = Duration::from_secs(5);

/// Reading stops once this much has arrived without a line end, and
/// what arrived is recorded as the request line.
const LINE_LIMIT: usize = 8 * 1024;

/// What a connection that closed or stalled before its request line is
/// recorded as. It reached the proxy, so it was a request all the same.
pub const NO_REQUEST_LINE: &str = "(a connection that sent no request line)";

/// The proxy, recording from [`Guard::start`] until [`Guard::finish`].
pub struct Guard {
    addr: SocketAddr,
    accepted: mpsc::Receiver<JoinHandle<Option<String>>>,
}

impl Guard {
    /// Listen on an unused loopback port.
    ///
    /// # Errors
    /// When the port cannot be bound.
    pub fn start() -> io::Result<Self> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        let addr = listener.local_addr()?;
        let (tx, accepted) = mpsc::channel();
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let handle = thread::spawn(move || refuse(stream));
                if tx.send(handle).is_err() {
                    break;
                }
            }
        });
        Ok(Self { addr, accepted })
    }

    /// The proxy's URL, as the environment variables carry it.
    #[must_use]
    pub fn url(&self) -> String {
        format!("http://{}", self.addr)
    }

    /// The environment that sends every outside request to this proxy
    /// and lets loopback through. Both spellings of each name are set,
    /// so a stale variable of either case in the caller's environment
    /// cannot take precedence; where names are case-insensitive
    /// (Windows) the two are one variable with one value.
    #[must_use]
    pub fn env(&self) -> Vec<(&'static str, String)> {
        let url = self.url();
        let mut env = Vec::new();
        for name in [
            "http_proxy",
            "https_proxy",
            "all_proxy",
            "HTTP_PROXY",
            "HTTPS_PROXY",
            "ALL_PROXY",
        ] {
            env.push((name, url.clone()));
        }
        for name in ["no_proxy", "NO_PROXY"] {
            env.push((name, LOOPBACK.to_string()));
        }
        env
    }

    /// Stop recording and return every request the proxy was sent, in
    /// the order they arrived.
    ///
    /// A request still in the listener's queue when the command exits
    /// is counted too: a marker connection is made last, and every
    /// connection accepted ahead of it is waited for.
    ///
    /// # Errors
    /// When the marker connection cannot be made.
    pub fn finish(self) -> io::Result<Vec<String>> {
        let mark = marker();
        let mut stream = TcpStream::connect(self.addr)?;
        stream.write_all(format!("{mark}\r\n").as_bytes())?;
        drop(stream);
        let mut requests = Vec::new();
        for handle in &self.accepted {
            let line = handle.join().unwrap_or(None);
            if line.as_deref() == Some(mark.as_str()) {
                return Ok(requests);
            }
            requests.push(line.unwrap_or_else(|| NO_REQUEST_LINE.to_string()));
        }
        Err(io::Error::other("the proxy stopped listening"))
    }
}

/// A line no command would send: the marker [`Guard::finish`] waits for.
fn marker() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    format!("offline-run marker {} {nanos}", std::process::id())
}

/// Read the request line, say what was asked, and close the connection
/// without an answer: to the client the request failed, as it would
/// against a proxy that cannot connect anywhere.
fn refuse(mut stream: TcpStream) -> Option<String> {
    let line = request_line(&mut stream);
    if let Some(line) = &line {
        if !line.starts_with("offline-run marker ") {
            eprintln!("offline-run: refused {line}");
        }
    }
    line
}

fn request_line(stream: &mut TcpStream) -> Option<String> {
    stream.set_read_timeout(Some(READ_LIMIT)).ok()?;
    let mut read = Vec::new();
    let mut chunk = [0_u8; 1024];
    while read.len() < LINE_LIMIT && !read.windows(2).any(|w| w == b"\r\n") {
        match stream.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(n) => read.extend_from_slice(&chunk[..n]),
        }
    }
    let text = String::from_utf8_lossy(&read);
    let line = text.split("\r\n").next().unwrap_or("").trim();
    (!line.is_empty()).then(|| line.to_string())
}

/// The exit status a command's own `code` becomes as the tool's: zero
/// stays zero, a failure whose code fits in a byte keeps it, and any
/// other failure (a code past 255, as Windows allows, or none, as for
/// a signal) is 1. A failure never becomes a success.
#[must_use]
pub fn exit_byte(code: Option<i32>) -> u8 {
    match code {
        Some(0) => 0,
        Some(code) => u8::try_from(code)
            .ok()
            .filter(|&code| code != 0)
            .unwrap_or(1),
        None => 1,
    }
}

/// The report of a run that sent requests: each distinct request once,
/// with how many times it was sent, in the order first seen.
#[must_use]
pub fn report(requests: &[String]) -> String {
    let mut seen: Vec<(&str, usize)> = Vec::new();
    for request in requests {
        match seen.iter_mut().find(|(line, _)| *line == request.as_str()) {
            Some((_, count)) => *count += 1,
            None => seen.push((request.as_str(), 1)),
        }
    }
    let mut out = format!(
        "offline-run: the run sent {} request(s) toward the network, where only this machine's loopback may be reached:\n",
        requests.len()
    );
    for (line, count) in seen {
        out.push_str(&format!("  {count} x {line}\n"));
    }
    out.push_str(
        "offline-run: under cargo test, run again with `-- --test-threads=1` to see each request printed beside the test that sent it\n",
    );
    out
}
