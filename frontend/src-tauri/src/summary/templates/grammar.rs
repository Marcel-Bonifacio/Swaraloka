//! Fills in the sections a built-in model leaves out of its report. Small models often stop
//! before the last sections of a template. When that happens, the caller writes the next
//! section's `**Title**` heading into the answer and lets the model go on from there, held by a
//! llama.cpp grammar (GBNF) to the template's remaining headings, in order: lines can't start a
//! heading of their own, so it can't rename a section, add one or wrap up in a code block.
//!
//! Only the filling in is held to the grammar. Holding the whole report to it made a 2B model
//! ramble on in its last section instead of stopping. The last line needn't end in a newline:
//! models often stop right after the final full stop, and one that can't keeps writing.

use super::types::Template;

/// A GBNF string literal for `text`.
fn literal(text: &str) -> String {
    let mut out = String::from("\"");
    for c in text.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// A section's heading line, as the report template shows it.
pub fn heading(template: &Template, index: usize) -> String {
    format!("**{}**\n", template.sections[index].title.trim())
}

/// Rules for sections `first..`: `rest{i}` is sections i.. in order, each optional, then the
/// line rules.
fn rules(template: &Template, first: usize) -> String {
    let n = template.sections.len();
    let mut out = String::new();
    for i in first..n {
        out.push_str(&format!("s{i} ::= {} blank* body\n", literal(&heading(template, i))));
        if i + 1 < n {
            out.push_str(&format!("rest{i} ::= (s{i} rest{})?\n", i + 1));
        } else {
            out.push_str(&format!("rest{i} ::= s{i}?\n"));
        }
    }
    out.push_str(
        "body ::= line (line | blank)*\n\
# A line may start with anything but `#`, `**` or a blank; `* ` bullets and indented items are fine.\n\
line ::= start [^\\n]* \"\\n\"\n\
start ::= [^\\n#* \\t] | \"* \" | [ \\t]+ [-*0-9]\n\
blank ::= [ \\t]* \"\\n\"\n\
# The last line may stop without a newline.\n\
end ::= (start [^\\n]*)?\n",
    );
    out
}

/// The grammar for going on after the caller wrote section `index`'s heading.
pub fn continuation_grammar(template: &Template, index: usize) -> Option<String> {
    if index >= template.sections.len() {
        return None;
    }
    let next = index + 1;
    let rest = if next < template.sections.len() { format!(" rest{next}") } else { String::new() };
    let mut grammar = format!("root ::= blank* body{rest} end\n");
    // `rules` also writes s{index} and rest{index}; unused rules are fine in GBNF.
    grammar.push_str(&rules(template, index));
    Some(grammar)
}

/// The title of a heading line: `**Title**`, `**Title:**`, `**Title**:` or `## Title`.
fn heading_title(line: &str) -> Option<&str> {
    let line = line.trim();
    let title = if let Some(rest) = line.strip_prefix('#') {
        rest.trim_start_matches('#').trim()
    } else {
        line.strip_prefix("**")?.trim_end_matches(':').strip_suffix("**")?
    };
    Some(title.trim().trim_end_matches(':').trim())
}

/// The section to fill in next: the one after the last of the template's sections that
/// `report` has, if that isn't the last one. Sections missing in between are left alone (the
/// model may have merged them), and so is a report with none of the headings, which a
/// filled-in template would only repeat.
pub fn next_missing_section(report: &str, template: &Template) -> Option<usize> {
    let titles: Vec<String> = report
        .lines()
        .filter_map(heading_title)
        .map(str::to_lowercase)
        .collect();
    let last = template
        .sections
        .iter()
        .rposition(|section| titles.contains(&section.title.trim().to_lowercase()))?;
    (last + 1 < template.sections.len()).then_some(last + 1)
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::types::TemplateSection;

    fn template(titles: &[&str]) -> Template {
        Template {
            name: "T".into(),
            description: "d".into(),
            sections: titles
                .iter()
                .map(|t| TemplateSection {
                    title: t.to_string(),
                    instruction: "i".into(),
                    format: "list".into(),
                    item_format: None,
                    example_item_format: None,
                })
                .collect(),
        }
    }

    #[test]
    fn continuation_starts_inside_the_written_section() {
        let t = template(&["Summary", "Decisions", "Action Items"]);
        let grammar = continuation_grammar(&t, 1).unwrap();
        assert!(grammar.starts_with("root ::= blank* body rest2 end\n"));
        assert!(grammar.contains("rest2 ::= s2?\n"));
        assert!(grammar.contains("s2 ::= \"**Action Items**\\n\" blank* body\n"));
        assert_eq!(continuation_grammar(&t, 2).unwrap().lines().next(), Some("root ::= blank* body end"));
        assert_eq!(continuation_grammar(&t, 3), None);
    }

    #[test]
    fn titles_are_escaped() {
        let grammar = continuation_grammar(&template(&["A", r#"Say "hi" \ bye"#]), 0).unwrap();
        assert!(grammar.contains(r#"s1 ::= "**Say \"hi\" \\ bye**\n" blank* body"#));
    }

    #[test]
    fn fills_in_after_the_last_section_written() {
        let t = template(&["Summary", "Decisions", "Action Items"]);
        assert_eq!(next_missing_section("# T\n**Summary**\nx\n**Decisions**\ny\n", &t), Some(2));
        assert_eq!(next_missing_section("# T\n**Summary**\nx\n", &t), Some(1));
        assert_eq!(
            next_missing_section("# T\n**Summary**\nx\n**Decisions**\ny\n**Action Items**\n- z", &t),
            None
        );
        // Slightly different headings still count.
        assert_eq!(next_missing_section("# T\n**summary:**\nx\n## Decisions\ny\n", &t), Some(2));
        assert_eq!(next_missing_section("# T\n**Summary**:\nx\n", &t), Some(1));
        // A gap in the middle is left alone; so is a report with none of the headings.
        assert_eq!(next_missing_section("# T\n**Summary**\nx\n**Action Items**\n- z", &t), None);
        assert_eq!(next_missing_section("# T\n**Overview**\nx\n", &t), None);
        assert_eq!(next_missing_section("**Bold text** in a line\n", &t), None);
    }
}
