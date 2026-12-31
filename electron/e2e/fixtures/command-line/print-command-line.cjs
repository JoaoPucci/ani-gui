// Print the command line and proxy setting a launch hands the app, in
// the app's place, and exit.
//
//     node print-command-line.cjs <program> [args...]
//
// Started as spawnPackagedApp's `via`, this gets the app's command line
// as its arguments and the app's environment as its own, and runs
// nothing: it writes one JSON object to stdout, {"argv": [<program>,
// ...args], "proxy": <the http_proxy it was given>}, and exits 0
// (chromium-proxy.spec.ts).

process.stdout.write(
  `${JSON.stringify({ argv: process.argv.slice(2), proxy: process.env.http_proxy ?? null })}\n`,
);
