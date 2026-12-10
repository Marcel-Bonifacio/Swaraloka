//! Reads action items out of a summary's Markdown.
//!
//! Looks for a section whose heading names actions ("Action items", "Next
//! steps", "To-dos", "Follow-ups", "Tasks") and reads its table rows and list
//! items. Nothing outside such a section is read, and no model is involved.

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExtractedItem {
    pub text: String,
    pub owner: Option<String>,
    pub due: Option<String>,
    pub done: bool,
}

const MAX_ITEMS: usize = 100;
const MAX_TEXT_CHARS: usize = 500;
const MAX_FIELD_CHARS: usize = 80;

pub fn extract_action_items(markdown: &str) -> Vec<ExtractedItem> {
    let mut items: Vec<ExtractedItem> = Vec::new();
    let mut section_level: Option<usize> = None;
    let mut columns: Option<Columns> = None;
    let mut in_fence = false;

    for raw in markdown.lines() {
        let line = raw.trim();
        if line.starts_with("```") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        if let Some((level, title)) = heading(line) {
            match section_level {
                // A deeper heading inside the section (for example a person's name) stays in it.
                Some(current) if level > current => {}
                _ => section_level = is_action_heading(&title).then_some(level),
            }
            columns = None;
            continue;
        }
        if section_level.is_none() || line.is_empty() {
            if line.is_empty() {
                columns = None;
            }
            continue;
        }
        if line.starts_with('|') {
            let cells = table_cells(line);
            if is_separator_row(&cells) {
                continue;
            }
            match &columns {
                None => columns = Some(Columns::from_header(&cells)),
                Some(cols) => {
                    if let Some(item) = cols.item(&cells) {
                        items.push(item);
                    }
                }
            }
        } else if let Some((done, text)) = list_item(line) {
            columns = None;
            if !text.chars().any(char::is_alphanumeric) {
                continue;
            }
            if let Some(item) = item_from_text(&text, done) {
                items.push(item);
            }
        }
        if items.len() >= MAX_ITEMS {
            break;
        }
    }

    // The same task listed twice is one item.
    let mut seen = std::collections::HashSet::new();
    items.retain(|item| seen.insert((item_key(&item.text), item.owner.as_deref().map(item_key))));
    items
}

/// The form an item's text is compared in: lower case, single spaces.
pub fn item_key(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn heading(line: &str) -> Option<(usize, String)> {
    let level = line.chars().take_while(|&c| c == '#').count();
    if (1..=6).contains(&level) && line[level..].starts_with(' ') {
        return Some((level, plain(line[level..].trim_end_matches('#'))));
    }
    // A line that is only bold text is used as a heading by some models.
    let bold = line.strip_prefix("**").and_then(|l| l.strip_suffix("**"));
    match bold {
        Some(inner) if !inner.contains("**") && inner.chars().count() <= 60 => {
            Some((6, plain(inner.trim_end_matches(':'))))
        }
        _ => None,
    }
}

fn is_action_heading(title: &str) -> bool {
    let lower = title.to_lowercase();
    let words: Vec<&str> = lower
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .collect();
    let has = |options: &[&str]| words.iter().any(|w| options.contains(w));
    let pair = |first: &str, second: &[&str]| {
        words
            .windows(2)
            .any(|w| w[0] == first && second.contains(&w[1]))
    };
    // Whole words only: "Customer satisfaction" is not an action section.
    has(&["action", "actions", "task", "tasks", "todo", "todos", "followup", "followups"])
        || pair("next", &["step", "steps"])
        || pair("follow", &["up", "ups"])
        // "To do" only at the start, so "What to do about churn" does not count.
        || (words.len() >= 2 && words[0] == "to" && matches!(words[1], "do" | "dos"))
}

fn table_cells(line: &str) -> Vec<String> {
    let inner = line.trim().trim_start_matches('|');
    let inner = inner.strip_suffix('|').unwrap_or(inner);
    let mut cells = Vec::new();
    let mut cell = String::new();
    let mut chars = inner.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\\' if chars.peek() == Some(&'|') => cell.push(chars.next().unwrap()),
            '|' => cells.push(std::mem::take(&mut cell).trim().to_string()),
            _ => cell.push(c),
        }
    }
    cells.push(cell.trim().to_string());
    cells
}

fn is_separator_row(cells: &[String]) -> bool {
    cells
        .iter()
        .all(|c| !c.is_empty() && c.chars().all(|ch| matches!(ch, '-' | ':' | ' ')))
}

struct Columns {
    task: usize,
    owner: Option<usize>,
    due: Option<usize>,
}

impl Columns {
    fn from_header(cells: &[String]) -> Self {
        let names: Vec<String> = cells.iter().map(|c| plain(c).to_lowercase()).collect();
        let find = |words: &[&str]| {
            names
                .iter()
                .position(|n| words.iter().any(|w| n.contains(w)))
        };
        let owner = find(&[
            "owner",
            "assignee",
            "assigned",
            "who",
            "responsible",
            "person",
        ]);
        let due = find(&["due", "deadline", "when", "date"]);
        let task = find(&[
            "task",
            "action",
            "item",
            "what",
            "description",
            "to-do",
            "todo",
        ])
        .filter(|i| Some(*i) != owner && Some(*i) != due)
        .or_else(|| (0..names.len()).find(|i| Some(*i) != owner && Some(*i) != due))
        .unwrap_or(0);
        Self { task, owner, due }
    }

    fn item(&self, cells: &[String]) -> Option<ExtractedItem> {
        let cell = |index: Option<usize>| {
            index
                .and_then(|i| cells.get(i))
                .map(|c| plain(c))
                .and_then(|c| field(&c))
        };
        let text = clean_text(&plain(cells.get(self.task)?))?;
        Some(ExtractedItem {
            text,
            owner: cell(self.owner),
            due: cell(self.due),
            done: false,
        })
    }
}

/// A bullet or numbered list item: whether it is ticked, and its text.
fn list_item(line: &str) -> Option<(bool, String)> {
    let rest = ["- ", "* ", "+ "]
        .iter()
        .find_map(|bullet| line.strip_prefix(bullet))
        .or_else(|| {
            let digits = line.chars().take_while(|c| c.is_ascii_digit()).count();
            let after = line.get(digits..)?;
            (digits > 0 && digits <= 4)
                .then(|| {
                    after
                        .strip_prefix(". ")
                        .or_else(|| after.strip_prefix(") "))
                })
                .flatten()
        })?
        .trim();
    for (mark, done) in [("[ ]", false), ("[x]", true), ("[X]", true)] {
        if let Some(text) = rest.strip_prefix(mark) {
            return Some((done, text.trim().to_string()));
        }
    }
    Some((false, rest.to_string()))
}

/// Reads "**Ana:** draft the notes (due Friday)" style items.
fn item_from_text(raw: &str, done: bool) -> Option<ExtractedItem> {
    let mut text = raw.trim().to_string();
    let mut owner = None;
    let mut due = None;

    // A bold lead before a colon or dash is the owner: "**Ana:** ..." or "**Ana** - ...".
    if let Some(rest) = text.strip_prefix("**") {
        if let Some(end) = rest.find("**") {
            let lead = rest[..end].trim().trim_end_matches(':').trim();
            let tail = rest[end + 2..].trim_start();
            let after_separator = lead_separator(tail, rest[..end].trim_end().ends_with(':'));
            if let Some(tail) = after_separator {
                if looks_like_owner(lead) && !tail.is_empty() {
                    owner = field(&plain(lead));
                    text = tail.to_string();
                }
            }
        }
    }

    // A trailing "(due Friday)" or "(Ana, due Friday)".
    if text.ends_with(')') {
        if let Some(open) = text.rfind('(') {
            let inside = text[open + 1..text.len() - 1].trim();
            if let Some(position) = find_due(inside) {
                let before = inside[..position]
                    .trim()
                    .trim_end_matches([',', ';', '-', '–', '—'])
                    .trim();
                let after = inside[position + 3..].trim_start_matches([':', ' ']).trim();
                let after = after.strip_prefix("by ").unwrap_or(after);
                if !after.is_empty() && (before.is_empty() || looks_like_name(before)) {
                    due = field(&plain(after));
                    if owner.is_none() && !before.is_empty() {
                        owner = field(&plain(before));
                    }
                    text = text[..open].trim_end().to_string();
                }
            }
        }
    }

    let text = clean_text(&plain(&text))?;
    Some(ExtractedItem {
        text,
        owner,
        due,
        done,
    })
}

/// The text after the separator that follows a bold lead, if there is one.
fn lead_separator(tail: &str, colon_inside: bool) -> Option<&str> {
    if colon_inside {
        return Some(tail);
    }
    [":", "-", "–", "—"]
        .iter()
        .find_map(|separator| tail.strip_prefix(separator))
        .map(str::trim_start)
}

/// Where a standalone "due" starts: not part of "overdue", and followed by a
/// colon, a space or the end. Searched in the text itself, so the position is
/// always on a character boundary.
fn find_due(text: &str) -> Option<usize> {
    let bytes = text.as_bytes();
    (0..bytes.len().saturating_sub(2)).find(|&at| {
        bytes[at..at + 3].eq_ignore_ascii_case(b"due")
            && !text[..at]
                .chars()
                .next_back()
                .is_some_and(char::is_alphanumeric)
            && text[at + 3..]
                .chars()
                .next()
                .map_or(true, |c| c == ':' || c.is_whitespace())
    })
}

/// A bold lead is taken as the owner only when every word starts with a
/// capital, as names and team names do. "Finalize budget:" stays in the text.
fn looks_like_owner(text: &str) -> bool {
    looks_like_name(text)
        && text.split_whitespace().all(|word| {
            word.chars()
                .next()
                .is_some_and(|c| c.is_uppercase() || !c.is_alphabetic())
        })
}

fn looks_like_name(text: &str) -> bool {
    let words = text.split_whitespace().count();
    (1..=4).contains(&words)
        && text.chars().count() <= 40
        && !text.contains(['.', '?', '!'])
        && text.chars().any(char::is_alphabetic)
}

/// Markdown inline marks removed: bold, italic, code, links (text kept), <br>.
fn plain(text: &str) -> String {
    let text = text
        .replace("<br>", " ")
        .replace("<br/>", " ")
        .replace("<br />", " ");
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        match c {
            '\\' if i + 1 < chars.len() => {
                out.push(chars[i + 1]);
                i += 2;
                continue;
            }
            '*' | '`' => {}
            '_' if chars.get(i + 1) == Some(&'_') || (i > 0 && chars[i - 1] == '_') => {}
            '[' => {
                // [text](url) keeps its text.
                let close = chars[i + 1..].iter().position(|&x| x == ']');
                if let Some(end) = close {
                    if chars.get(i + end + 2) == Some(&'(') {
                        if let Some(paren) = chars[i + end + 3..].iter().position(|&x| x == ')') {
                            out.extend(&chars[i + 1..i + 1 + end]);
                            i += end + paren + 4;
                            continue;
                        }
                    }
                }
                out.push(c);
            }
            _ => out.push(c),
        }
        i += 1;
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn is_placeholder(text: &str) -> bool {
    let lower = text.to_lowercase();
    let lower = lower.trim_end_matches('.');
    matches!(
        lower,
        "" | "-" | "–" | "—" | "none" | "n/a" | "na" | "tbd" | "nil" | "unassigned"
    ) || lower.starts_with("no action item")
        || lower.starts_with("none ")
        || lower.starts_with("no next step")
        || lower.starts_with("no follow-up")
        || lower.starts_with("no tasks")
}

fn clean_text(text: &str) -> Option<String> {
    let text = text.trim();
    if is_placeholder(text) {
        return None;
    }
    Some(text.chars().take(MAX_TEXT_CHARS).collect())
}

/// An owner or due value, or nothing for placeholders such as "-" or "TBD".
fn field(text: &str) -> Option<String> {
    let text = text.trim();
    if is_placeholder(text) {
        return None;
    }
    Some(text.chars().take(MAX_FIELD_CHARS).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(text: &str, owner: Option<&str>, due: Option<&str>, done: bool) -> ExtractedItem {
        ExtractedItem {
            text: text.into(),
            owner: owner.map(Into::into),
            due: due.map(Into::into),
            done,
        }
    }

    #[test]
    fn reads_the_table_the_standard_template_writes() {
        let md = "# Sync\n\n## Decisions\n- Ship it\n\n## Action Items\n\n| **Owner** | Task | Due |\n| --- | --- | --- |\n| Ana | Draft the **release notes** | Friday |\n| Ben | Measure speed \\| memory | - |\n| - | None | |\n\n## Notes\n- Not an action\n";
        assert_eq!(
            extract_action_items(md),
            vec![
                item(
                    "Draft the release notes",
                    Some("Ana"),
                    Some("Friday"),
                    false
                ),
                item("Measure speed | memory", Some("Ben"), None, false),
            ]
        );
    }

    #[test]
    fn reads_lists_with_owners_due_dates_and_ticks() {
        let md = "### Next steps\n- [x] Share the recording\n- [ ] **Ana:** Move the review (due Tuesday)\n- **Ben** - check the budget\n1. Send the invite (Cleo, due: 12 Dec)\n* Call the vendor (they asked twice)\n- No action items.\n";
        assert_eq!(
            extract_action_items(md),
            vec![
                item("Share the recording", None, None, true),
                item("Move the review", Some("Ana"), Some("Tuesday"), false),
                item("check the budget", Some("Ben"), None, false),
                item("Send the invite", Some("Cleo"), Some("12 Dec"), false),
                item("Call the vendor (they asked twice)", None, None, false),
            ]
        );
    }

    #[test]
    fn only_action_sections_are_read() {
        let md = "## Summary\n- We talked\n\n## Action items\n- Write the plan\n- write   the PLAN\n\n#### Ana\n- Book a room\n\n## Risks\n- Late delivery\n\n```\n## Action items\n- not real\n```\n";
        assert_eq!(
            extract_action_items(md),
            vec![
                item("Write the plan", None, None, false),
                item("Book a room", None, None, false)
            ]
        );
        assert!(extract_action_items("Just a paragraph.").is_empty());
        // A bold line is read as a heading; its section ends at the next heading.
        assert_eq!(
            extract_action_items("**Action items:**\n- Call Dee\n\n### Other\n- Skip"),
            vec![item("Call Dee", None, None, false)]
        );
    }

    #[test]
    fn headings_and_due_dates_match_whole_words() {
        for title in [
            "Action Items",
            "Next steps",
            "To-dos",
            "To do",
            "TODO",
            "Follow-ups",
            "Follow up",
            "Tasks for the team",
            "Key actions",
        ] {
            assert!(is_action_heading(title), "{title}");
        }
        for title in [
            "Customer satisfaction",
            "Transactions",
            "Multitasking",
            "What to do about churn",
            "Traction",
            "Summary",
        ] {
            assert!(!is_action_heading(title), "{title}");
        }
        let md = "## Action items\n- Chase invoices (overdue since March)\n- Send invite (İlker İnan, due çarşamba)\n- Call Dee (DUE: Mon)\n- **Finalize budget:** Ana sends numbers\n- - -\n| Owner | Task |\n|---|---|\n| Ana | Send report |\n| Ben | Send report |\n";
        assert_eq!(
            extract_action_items(md),
            vec![
                item("Chase invoices (overdue since March)", None, None, false),
                item("Send invite", Some("İlker İnan"), Some("çarşamba"), false),
                item("Call Dee", None, Some("Mon"), false),
                item("Finalize budget: Ana sends numbers", None, None, false),
                item("Send report", Some("Ana"), None, false),
                item("Send report", Some("Ben"), None, false),
            ]
        );
    }

    #[test]
    fn tables_without_a_task_column_use_the_first_free_column() {
        let md = "## Follow-ups\n| Who | Thing | When |\n|---|---|---|\n| Dee | Renew the licence | Q1 |\n";
        assert_eq!(
            extract_action_items(md),
            vec![item("Renew the licence", Some("Dee"), Some("Q1"), false)]
        );
    }
}
