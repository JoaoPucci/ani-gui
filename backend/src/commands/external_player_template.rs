//! Building an external player's argument vector from a command
//! template — the custom form and the token substitution it runs on;
//! split from [`super`] so each file stays inside the CRAP gate's
//! per-file bar.

use super::*;

/// Shared argv assembly for the three known players — same shape,
/// different flag names. Order: title, referrer, audio language,
/// subtitles, URL last.
pub(super) fn build_argv_with_template(
    args: &LaunchArgs,
    title_flag: &str,
    referrer_flag: &str,
    audio_flag: &str,
    sub_flag: SubFlag,
) -> Vec<String> {
    let mut argv = Vec::with_capacity(3 + args.subtitle_urls.len());
    if let Some(t) = &args.title {
        argv.push(format!("{title_flag}{t}"));
    }
    if let Some(r) = &args.referer {
        argv.push(format!("{referrer_flag}{r}"));
    }
    if let Some(l) = &args.audio_language {
        argv.push(format!("{audio_flag}{l}"));
    }
    match sub_flag {
        SubFlag::Each(flag, off) => {
            // A show remembered Off starts with its subtitles off,
            // every track still there to turn on.
            if args.subtitles_off {
                argv.push(off.to_string());
            }
            // Fitted to the command line beside everything else on it,
            // the stream URL that follows included.
            let fixed: Vec<String> = argv
                .iter()
                .cloned()
                .chain(std::iter::once(args.stream_url.clone()))
                .collect();
            let flags = args
                .subtitle_urls
                .iter()
                .map(|u| format!("{flag}{u}"))
                .collect();
            // Measured for the program that launches: a blank command
            // runs the type's standard one.
            let program =
                super::player_program(&args.player_command, args.player_kind).unwrap_or_default();
            argv.extend(crate::commands::command_line::flags_within_budget(
                program, &fixed, flags,
            ));
        }
        // One file, and none for a show remembered Off.
        SubFlag::First(flag) if !args.subtitles_off => {
            argv.extend(args.subtitle_urls.first().map(|u| format!("{flag}{u}")))
        }
        SubFlag::First(_) => {}
    }
    argv.push(args.stream_url.clone());
    argv
}

/// Build argv for the Custom kind by shlex-splitting the template
/// and substituting placeholders per token. A token containing a
/// missing/empty placeholder is dropped from argv entirely so the
/// user can write `--referrer={referer}` without it landing as
/// `--referrer=` when the stream needs no referer. Which tokens are
/// kept is [`super::tokens::kept_tokens`]: also left out is a token a
/// substituted value would turn into an option, and with a dropped
/// value token the option written on its own just before it.
///
/// Empty/None template falls back to URL only.
pub(super) fn build_argv_custom(args: &LaunchArgs) -> Vec<String> {
    let template = match args.custom_args_template.as_deref() {
        Some(s) if !s.trim().is_empty() => s,
        _ => return vec![args.stream_url.clone()],
    };
    let tokens = match shlex::split(template) {
        Some(t) => t,
        // Bad quoting in the template — fall back to bare URL so the
        // user at least sees the stream open instead of silently
        // failing.
        None => return vec![args.stream_url.clone()],
    };
    let referer = args.referer.as_deref().unwrap_or("");
    let title = args.title.as_deref().unwrap_or("");
    // A template takes one file, and none for a show remembered Off.
    let subtitle = if args.subtitles_off {
        ""
    } else {
        args.subtitle_urls.first().map_or("", String::as_str)
    };
    let values = Values {
        url: args.stream_url.as_str(),
        referer,
        title,
        subtitle,
        audio_language: args.audio_language.as_deref().unwrap_or(""),
    };
    super::tokens::kept_tokens(tokens, |tok| substitute_token(tok, &values))
}

/// What a custom template's placeholders are filled with, each empty
/// when the launch has none.
struct Values<'a> {
    url: &'a str,
    referer: &'a str,
    title: &'a str,
    subtitle: &'a str,
    audio_language: &'a str,
}

/// Returns `Some(rendered)` when every placeholder in `tok` had a
/// non-empty value, `None` if any placeholder was empty (drop rule).
/// `{url}` is always present — tokens containing only `{url}` always
/// render. Unknown `{...}` placeholders pass through verbatim.
fn substitute_token(tok: &str, values: &Values<'_>) -> Option<String> {
    let mut out = String::with_capacity(tok.len());
    let mut chars = tok.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '{' {
            out.push(c);
            continue;
        }
        // Read placeholder name up to `}`.
        let mut name = String::new();
        let mut closed = false;
        for nc in chars.by_ref() {
            if nc == '}' {
                closed = true;
                break;
            }
            name.push(nc);
        }
        if !closed {
            // Unterminated `{...` — pass through literally.
            out.push('{');
            out.push_str(&name);
            continue;
        }
        let value = match name.as_str() {
            "url" => values.url,
            "referer" => values.referer,
            "subtitle" => values.subtitle,
            "title" => values.title,
            "audio_language" => values.audio_language,
            // Unknown placeholder — preserve verbatim.
            other => {
                out.push('{');
                out.push_str(other);
                out.push('}');
                continue;
            }
        };
        if value.is_empty() {
            // Drop the entire token: a flag with an empty value is
            // worse than no flag at all.
            return None;
        }
        out.push_str(value);
    }
    Some(out)
}
