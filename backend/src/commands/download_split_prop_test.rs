//! The output template against a model of how yt-dlp reads one: `%%`
//! is a literal `%`, `%(name)…` a field, and anything else itself.

use super::*;
use proptest::prelude::*;

/// What yt-dlp makes of `template`: the literal text with each `%%`
/// read as `%`, and the names of the fields in it, in order.
fn read(template: &str) -> (String, Vec<String>) {
    let mut literal = String::new();
    let mut fields = Vec::new();
    let mut rest = template;
    while let Some(at) = rest.find('%') {
        literal.push_str(&rest[..at]);
        let after = &rest[at + 1..];
        if let Some(tail) = after.strip_prefix('%') {
            literal.push('%');
            rest = tail;
        } else if let Some(field) = after.strip_prefix('(') {
            let close = field.find(')').expect("a field closes");
            fields.push(field[..close].to_string());
            // The conversion after the field: one letter.
            rest = &field[close + 2..];
            literal.push('#');
        } else {
            literal.push('%');
            rest = after;
        }
    }
    literal.push_str(rest);
    (literal, fields)
}

proptest! {
    /// Whatever the folder holds, yt-dlp reads it as written, and the
    /// part's number is the template's one field, at its end.
    #[test]
    fn the_folder_is_read_as_written(folder in "[a-zA-Z0-9 %()s.d_-]{0,24}") {
        let scratch = Path::new(&folder).join("s.part.mp4");
        let template = output_template(&scratch);
        let (literal, fields) = read(&template.to_string_lossy());
        prop_assert_eq!(fields, vec!["autonumber".to_string()]);
        prop_assert_eq!(
            literal,
            format!("{}.#.mp4", scratch.to_string_lossy())
        );
    }

    /// The format names the hinted language whatever tag it is, and
    /// always asks for the video first.
    #[test]
    fn the_format_asks_for_the_video_first(language in "[a-z]{2,3}(-[A-Z]{2})?") {
        let hint = AudioHint { language: language.clone(), others: Vec::new(), covers_all: true };
        let args = ytdlp_format(Some(&hint));
        prop_assert_eq!(args.len(), 2);
        prop_assert_eq!(&args[0], "-f");
        prop_assert_eq!(args[1].clone(), format!("bv*,ba[language={language}]"));
    }
}
