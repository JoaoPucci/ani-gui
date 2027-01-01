//! The output template against a model of how yt-dlp reads one: `%%`
//! is a literal `%`, `%(name)…` a field, and anything else itself.
//! The model leaves out the environment-variable expansion yt-dlp
//! applies to the path afterwards, so the folders here hold no `$`;
//! the folder never reaches the template, which the working-folder
//! cases hold (`download_ytdlp_output_test.rs`).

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
    /// Whatever `%`, parentheses and letters the folder holds, no
    /// field is read out of it: yt-dlp is given the scratch's own name,
    /// and the part's number is the one field in its `-o`, at the end.
    #[test]
    fn no_field_is_read_out_of_the_folder(folder in "[a-zA-Z0-9 %()s.d_-]{1,24}") {
        let scratch = Path::new("/d").join(&folder).join("s.part.mp4");
        let (_, name) = super::super::ytdlp_output::ytdlp_output(&scratch);
        let template = format!("{}{PARTS_TEMPLATE}", name.to_string_lossy());
        let (literal, fields) = read(&template);
        prop_assert_eq!(fields, vec!["autonumber".to_string()]);
        prop_assert_eq!(literal, "s.part.mp4.#.mp4".to_string());
    }

    /// Nor on the one-file path, whose `-o` is the scratch's name, with
    /// no field at all.
    #[test]
    fn no_field_is_read_out_of_the_folder_on_the_one_file_path(folder in "[a-zA-Z0-9 %()s.d_-]{1,24}") {
        let scratch = Path::new("/d").join(&folder).join("s.part.mp4");
        let (_, name) = super::super::ytdlp_output::ytdlp_output(&scratch);
        let (literal, fields) = read(&format!("{}{}", name.to_string_lossy(), output_suffix(None)));
        prop_assert_eq!(fields, Vec::<String>::new());
        prop_assert_eq!(literal, "s.part.mp4".to_string());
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

    /// Whatever the scratch is called, the join reads the first part
    /// then the second, maps the first's video and the second's audio,
    /// writes to the scratch last, and tags the audio only when the
    /// hint covers every rendition.
    #[test]
    fn the_join_reads_both_parts_and_writes_the_scratch_last(
        name in "[a-zA-Z0-9 ._-]{1,24}",
        language in "(ja|en|es|xx)",
        covers_all in any::<bool>(),
    ) {
        let scratch = Path::new("/d").join(format!("{name}.part.mp4"));
        let hint = AudioHint { language, others: Vec::new(), covers_all };
        let args = join_args(&scratch, Some(&hint));
        let at = |flag: &str| args.iter().position(|a| a == flag);
        let inputs: Vec<OsString> = args
            .windows(2)
            .filter(|w| w[0] == "-i")
            .map(|w| w[1].clone())
            .collect();
        prop_assert_eq!(
            inputs,
            vec![
                part(&scratch, VIDEO).into_os_string(),
                part(&scratch, AUDIO).into_os_string()
            ]
        );
        prop_assert!(args.windows(4).any(|w| w == ["-map", "0:v:0", "-map", "1:a:0"]));
        prop_assert_eq!(args.last(), Some(&scratch.clone().into_os_string()));
        let tagged = at("-metadata:s:a:0").is_some();
        let known = hint.language != "xx";
        prop_assert_eq!(tagged, covers_all && known);
    }
}
