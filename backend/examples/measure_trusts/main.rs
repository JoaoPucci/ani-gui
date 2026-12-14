//! The re-measure of the trusts, as `tools/measure-trusts.sh` runs it:
//!
//! ```text
//! measure_trusts --shows <shows.tsv> --transport <dir> --day <YYYY-MM-DD>
//! ```
//!
//! It asks megaplay for the sub and the dub of episode 1 of every show
//! of `--shows`, and zokoanime for the dub of the shows marked
//! `control`, through the app's own clients, paced as the study that
//! granted the trusts was: one request at a time, two seconds apart
//! ([`ani_gui::sources::measure`]). `--transport` is the directory the
//! packaging stages the impersonating transport in; the run refuses
//! one that does not hold it, since a plain curl is answered with the
//! sites' interstitial. `--day` is the day the lines it prints are
//! dated, in Japan Standard Time.
//!
//! It is the maintainer's, run from a home connection, never in CI.
//! Nothing it learns is kept: the sources and the dub check keep their
//! verdicts in a database in memory that ends with the run.

use std::io::Write as _;
use std::process::ExitCode;
use std::sync::Arc;

use ani_gui::meta::kitsu::KitsuClient;
use ani_gui::proxy::host_budget::HostBudget;
use ani_gui::scraper::direct::DirectClient;
use ani_gui::sources::by_number::ByNumber;
use ani_gui::sources::dub::{ProxyFiles, StreamFiles};
use ani_gui::sources::measure::kitsu::{Kitsu, Lengths as _};
use ani_gui::sources::measure::pace::{Pace, PacedFetch, PacedFiles};
use ani_gui::sources::measure::paste::Subject;
use ani_gui::sources::measure::{command, list, measure, record, report, Measuring, GAP};
use ani_gui::sources::registry::{self, clients::direct_site};
use ani_gui::sources::SourceId;

/// The source whose dub is trusted, and the order's trust that rests
/// on it.
const SUBJECT: SourceId = SourceId::Megaplay;
const ORDER: &str = "megaplay_first";

/// The source whose dub is checked: the positive control.
const CONTROL: SourceId = SourceId::Zokoanime;

#[tokio::main]
async fn main() -> ExitCode {
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(why) => {
            let _ = writeln!(std::io::stderr(), "measure_trusts: {why}");
            ExitCode::FAILURE
        }
    }
}

async fn run() -> Result<(), String> {
    let args = command::args(std::env::args().skip(1))?;
    let text = std::fs::read_to_string(&args.shows)
        .map_err(|e| format!("{}: {e}", args.shows.display()))?;
    let shows = list::parse(&text).map_err(|e| format!("{}: {e}", args.shows.display()))?;
    let current = registry::trust_lines();
    if !current.iter().any(|line| line.check == ORDER) {
        return Err(format!("no trust is listed as {ORDER}"));
    }
    let path_env = std::env::var("PATH").unwrap_or_default();
    let fetch = command::transport(&args.transport, &path_env)?;
    let mut out = std::io::stdout().lock();
    let say = |out: &mut std::io::StdoutLock<'_>, text: &str| {
        let _ = out.write_all(text.as_bytes());
        let _ = out.flush();
    };
    say(&mut out, &format!("transport\t{}\n", fetch.exe().display()));

    let pace = Pace::new(GAP);
    let pool = ani_gui::cache::open_in_memory().map_err(|e| format!("a scratch database: {e}"))?;
    let client = ani_gui::proxy::upstream::build_client().map_err(|e| format!("{e}"))?;
    let files: Arc<dyn StreamFiles> = Arc::new(PacedFiles::new(
        Arc::new(ProxyFiles::new(client, HostBudget::fresh())),
        Arc::clone(&pace),
    ));
    let source = |id: SourceId| {
        let site = direct_site(id).expect("a source asked by number");
        let paced = PacedFetch::new(fetch.clone(), Arc::clone(&pace));
        let pages = Arc::new(DirectClient::new(paced, site));
        ByNumber::new(id.descriptor(), pages, pool.clone()).with_files(Arc::clone(&files))
    };
    let (subject, control) = (source(SUBJECT), source(CONTROL));
    let kitsu = Kitsu::new(KitsuClient::new(
        ani_gui::proxy::upstream::build_meta_client(),
    ));
    let measuring = Measuring {
        subject: &subject,
        control: &control,
        kitsu: &kitsu,
        pool: &pool,
    };

    let started = tokio::time::Instant::now();
    let mut measured = Vec::with_capacity(shows.len());
    for show in &shows {
        let found = measure(&measuring, show).await;
        say(&mut out, &record::show(&found));
        measured.push(found);
    }
    let subject = Subject {
        source: SUBJECT.label(),
        order: ORDER,
    };
    let concluded = report::report(&measured, subject, CONTROL.label(), &current, &args.day);
    say(&mut out, &concluded);
    say(
        &mut out,
        &report::cost(pace.sent(), kitsu.asked(), started.elapsed()),
    );
    Ok(())
}
