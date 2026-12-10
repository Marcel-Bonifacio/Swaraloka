//! Finding the passages of past meetings that best match a question, and the prompt that
//! asks the summary model to answer from them. Pure functions: no database and no model.
//!
//! Matching is by words. Transcript lines are grouped into passages of about
//! `PASSAGE_WORDS` words and ranked with BM25, so a passage that uses a rare word from
//! the question ranks above one that repeats a common one.

use serde::Serialize;
use std::collections::{HashMap, HashSet};

/// Words of the question used for matching, at most.
pub const MAX_TERMS: usize = 12;
/// Rough size of one passage.
const PASSAGE_WORDS: usize = 120;
/// Passages from one meeting, at most, so one long meeting can't fill the answer.
const PER_MEETING: usize = 3;

/// Words that say nothing about what to look for.
const STOPWORDS: &[&str] = &[
    "a",
    "about",
    "after",
    "again",
    "all",
    "also",
    "am",
    "an",
    "and",
    "any",
    "anyone",
    "anything",
    "are",
    "as",
    "at",
    "be",
    "been",
    "before",
    "being",
    "between",
    "both",
    "but",
    "by",
    "can",
    "could",
    "did",
    "do",
    "does",
    "doing",
    "done",
    "during",
    "each",
    "ever",
    "for",
    "from",
    "get",
    "got",
    "had",
    "has",
    "have",
    "having",
    "he",
    "her",
    "here",
    "him",
    "his",
    "how",
    "i",
    "if",
    "in",
    "into",
    "is",
    "it",
    "its",
    "just",
    "last",
    "let",
    "me",
    "meeting",
    "meetings",
    "mention",
    "mentioned",
    "more",
    "most",
    "my",
    "no",
    "not",
    "of",
    "on",
    "or",
    "our",
    "out",
    "over",
    "please",
    "said",
    "say",
    "says",
    "she",
    "should",
    "so",
    "some",
    "someone",
    "something",
    "talk",
    "talked",
    "tell",
    "than",
    "that",
    "the",
    "their",
    "them",
    "then",
    "there",
    "these",
    "they",
    "this",
    "those",
    "to",
    "too",
    "up",
    "us",
    "was",
    "we",
    "were",
    "what",
    "whats",
    "when",
    "where",
    "which",
    "while",
    "who",
    "whom",
    "why",
    "will",
    "with",
    "would",
    "you",
    "your",
    // The part before the apostrophe in "don't", "isn't" and so on.
    "aren",
    "couldn",
    "didn",
    "doesn",
    "don",
    "hadn",
    "hasn",
    "haven",
    "isn",
    "shouldn",
    "wasn",
    "weren",
    "won",
    "wouldn",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Transcript,
    Summary,
}

/// One transcript line or summary paragraph, in meeting order.
#[derive(Debug, Clone)]
pub struct Piece {
    pub meeting_id: String,
    pub meeting_title: String,
    pub meeting_date: String,
    pub kind: Kind,
    /// Seconds from the start of the recording, for transcript lines that have it.
    pub at_seconds: Option<f64>,
    pub text: String,
}

/// Consecutive pieces of one meeting, ranked as a unit.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Passage {
    pub meeting_id: String,
    pub meeting_title: String,
    pub meeting_date: String,
    pub kind: Kind,
    pub at_seconds: Option<f64>,
    pub text: String,
    #[serde(skip)]
    pub score: f64,
}

fn is_cons(w: &[u8], i: usize) -> bool {
    match w[i] {
        b'a' | b'e' | b'i' | b'o' | b'u' => false,
        b'y' => i == 0 || !is_cons(w, i - 1),
        _ => true,
    }
}

/// How many vowel-consonant runs a word has (Porter's "m").
fn measure(w: &[u8]) -> usize {
    let (n, mut i, mut m) = (w.len(), 0, 0);
    while i < n && is_cons(w, i) {
        i += 1;
    }
    loop {
        while i < n && !is_cons(w, i) {
            i += 1;
        }
        if i >= n {
            return m;
        }
        while i < n && is_cons(w, i) {
            i += 1;
        }
        m += 1;
    }
}

fn has_vowel(w: &[u8]) -> bool {
    (0..w.len()).any(|i| !is_cons(w, i))
}

/// Consonant, vowel, consonant at the end, the last not w, x or y ("hop", "hir").
fn ends_cvc(w: &[u8]) -> bool {
    let n = w.len();
    n >= 3
        && is_cons(w, n - 3)
        && !is_cons(w, n - 2)
        && is_cons(w, n - 1)
        && !matches!(w[n - 1], b'w' | b'x' | b'y')
}

/// Lowercase, with English endings removed the way the first steps of the Porter stemmer
/// do, so "budgets" matches "budget", "hiring" matches "hire" and "decided" matches
/// "decide". Words that aren't plain ASCII are only lowercased.
fn stem(word: &str) -> String {
    let lower = word.to_lowercase();
    let lower = lower
        .strip_suffix("'s")
        .or_else(|| lower.strip_suffix("’s"))
        .unwrap_or(&lower)
        .to_string();
    if !lower.is_ascii() || lower.len() <= 2 {
        return lower;
    }
    let mut w = lower.into_bytes();
    let ends = |w: &[u8], s: &str| w.ends_with(s.as_bytes());
    // Plurals.
    if ends(&w, "sses") || ends(&w, "ies") {
        w.truncate(w.len() - 2);
    } else if !ends(&w, "ss") && ends(&w, "s") {
        w.pop();
    }
    // -ed and -ing.
    let n = w.len();
    let mut stripped = false;
    if ends(&w, "eed") {
        if measure(&w[..n - 3]) > 0 {
            w.pop();
        }
    } else if ends(&w, "ed") && has_vowel(&w[..n - 2]) {
        w.truncate(n - 2);
        stripped = true;
    } else if ends(&w, "ing") && has_vowel(&w[..n - 3]) {
        w.truncate(n - 3);
        stripped = true;
    }
    if stripped {
        let n = w.len();
        if ends(&w, "at") || ends(&w, "bl") || ends(&w, "iz") {
            w.push(b'e');
        } else if n >= 2
            && w[n - 1] == w[n - 2]
            && is_cons(&w, n - 1)
            && !matches!(w[n - 1], b'l' | b's' | b'z')
        {
            w.pop();
        } else if measure(&w) == 1 && ends_cvc(&w) {
            w.push(b'e');
        }
    }
    // -y after a vowel-bearing stem.
    let n = w.len();
    if n >= 2 && w[n - 1] == b'y' && has_vowel(&w[..n - 1]) {
        w[n - 1] = b'i';
    }
    // A final e, unless the word is short like "hire" or "note".
    let n = w.len();
    if n >= 2 && w[n - 1] == b'e' {
        let m = measure(&w[..n - 1]);
        if m > 1 || (m == 1 && !ends_cvc(&w[..n - 1])) {
            w.pop();
        }
    }
    String::from_utf8(w).unwrap_or_default()
}

fn raw_words(text: &str) -> impl Iterator<Item = &str> {
    text.split(|c: char| !(c.is_alphanumeric() || c == '\'' || c == '’'))
        .map(|w| w.trim_matches(|c| c == '\'' || c == '’'))
        .filter(|w| !w.is_empty())
}

/// The words of a text, stemmed, for matching.
pub fn words(text: &str) -> Vec<String> {
    raw_words(text).map(stem).collect()
}

/// The words of a question worth matching, stemmed, in order and without repeats.
pub fn query_terms(question: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    raw_words(question)
        .filter(|w| {
            let lower = w.to_lowercase();
            let base = lower.split(['\'', '’']).next().unwrap_or_default();
            !STOPWORDS.contains(&base) && (w.chars().count() > 1 || w.chars().all(char::is_numeric))
        })
        .map(stem)
        .filter(|t| seen.insert(t.clone()))
        .take(MAX_TERMS)
        .collect()
}

/// The part of a stemmed word that every form of it contains, for the database search:
/// "hire" comes from "hiring" and "compani" from "company", so the final e or i goes.
pub fn search_fragment(term: &str) -> &str {
    match term.strip_suffix(['e', 'i']) {
        Some(rest) if rest.chars().count() >= 2 => rest,
        _ => term,
    }
}

/// Splits a summary into paragraphs without Markdown markers, each starting with the
/// heading it sits under so it keeps its topic.
pub fn summary_paragraphs(markdown: &str) -> Vec<String> {
    fn clean(line: &str) -> String {
        line.trim()
            .trim_start_matches(['#', '>', '-', '*', '+'])
            .trim()
            .replace("**", "")
    }
    fn flush(out: &mut Vec<String>, heading: &str, body: &mut String) {
        let text = body.trim();
        if !text.is_empty() {
            out.push(if heading.is_empty() {
                text.to_string()
            } else {
                format!("{}: {}", heading, text)
            });
        }
        body.clear();
    }
    let (mut out, mut heading, mut body) = (vec![], String::new(), String::new());
    for line in markdown.lines() {
        if line.trim_start().starts_with('#') {
            flush(&mut out, &heading, &mut body);
            heading = clean(line);
            continue;
        }
        let text = clean(line);
        if text.is_empty() {
            flush(&mut out, &heading, &mut body);
        } else {
            body.push_str(&text);
            body.push(' ');
        }
    }
    flush(&mut out, &heading, &mut body);
    out
}

/// Groups consecutive pieces of the same meeting into passages of about `PASSAGE_WORDS` words.
pub fn passages(pieces: Vec<Piece>) -> Vec<Passage> {
    let mut out: Vec<Passage> = vec![];
    let mut count = 0;
    for piece in pieces {
        let n = raw_words(&piece.text).count();
        if n == 0 {
            continue;
        }
        let joins = out.last().is_some_and(|last| {
            last.meeting_id == piece.meeting_id
                && last.kind == piece.kind
                && count + n <= PASSAGE_WORDS
        });
        if joins {
            let last = out.last_mut().expect("checked above");
            last.text.push(if piece.kind == Kind::Summary {
                '\n'
            } else {
                ' '
            });
            last.text.push_str(piece.text.trim());
            count += n;
        } else {
            count = n;
            out.push(Passage {
                meeting_id: piece.meeting_id,
                meeting_title: piece.meeting_title,
                meeting_date: piece.meeting_date,
                kind: piece.kind,
                at_seconds: piece.at_seconds,
                text: piece.text.trim().to_string(),
                score: 0.0,
            });
        }
    }
    out
}

/// Ranks passages by BM25 against the question's terms, best first. Passages that match
/// no term are dropped. Equal scores go to the newer meeting.
pub fn rank(mut list: Vec<Passage>, terms: &[String]) -> Vec<Passage> {
    if terms.is_empty() || list.is_empty() {
        return vec![];
    }
    const K1: f64 = 1.2;
    const B: f64 = 0.75;
    let counts: Vec<HashMap<String, usize>> = list
        .iter()
        .map(|p| {
            let mut tf = HashMap::new();
            for w in words(&p.text) {
                *tf.entry(w).or_insert(0) += 1;
            }
            tf
        })
        .collect();
    let lengths: Vec<f64> = counts
        .iter()
        .map(|tf| tf.values().sum::<usize>() as f64)
        .collect();
    let avg = (lengths.iter().sum::<f64>() / lengths.len() as f64).max(1.0);
    let n = list.len() as f64;
    let idf: Vec<f64> = terms
        .iter()
        .map(|t| {
            let df = counts.iter().filter(|tf| tf.contains_key(t)).count() as f64;
            ((n - df + 0.5) / (df + 0.5) + 1.0).ln()
        })
        .collect();
    for (i, passage) in list.iter_mut().enumerate() {
        let mut score = 0.0;
        let mut matched = 0;
        for (t, term) in terms.iter().enumerate() {
            let tf = *counts[i].get(term).unwrap_or(&0) as f64;
            if tf > 0.0 {
                matched += 1;
                score += idf[t] * tf * (K1 + 1.0) / (tf + K1 * (1.0 - B + B * lengths[i] / avg));
            }
        }
        // Passages that match more of the question's words come first.
        passage.score = score * (1.0 + matched as f64 / terms.len() as f64);
    }
    list.retain(|p| p.score > 0.0);
    list.sort_by(|a, b| {
        b.score
            .total_cmp(&a.score)
            .then_with(|| b.meeting_date.cmp(&a.meeting_date))
    });
    list
}

/// About how many tokens a text takes.
pub fn rough_tokens(text: &str) -> usize {
    text.chars().count() / 4 + 1
}

/// The best passages that fit in `budget_tokens`, at most `max` and `PER_MEETING` per meeting.
pub fn pick(ranked: Vec<Passage>, budget_tokens: usize, max: usize) -> Vec<Passage> {
    let mut out = vec![];
    let mut used = 0;
    let mut per_meeting: HashMap<String, usize> = HashMap::new();
    for passage in ranked {
        if out.len() >= max {
            break;
        }
        let cost = rough_tokens(&passage.text) + 20;
        let taken = per_meeting.entry(passage.meeting_id.clone()).or_insert(0);
        if *taken >= PER_MEETING || used + cost > budget_tokens {
            continue;
        }
        *taken += 1;
        used += cost;
        out.push(passage);
    }
    out
}

/// "12:05" or "1:02:05".
pub fn clock(seconds: f64) -> String {
    let s = seconds.max(0.0) as u64;
    if s >= 3600 {
        format!("{}:{:02}:{:02}", s / 3600, s / 60 % 60, s % 60)
    } else {
        format!("{}:{:02}", s / 60, s % 60)
    }
}

pub const SYSTEM_PROMPT: &str = "You answer questions about the user's past meetings. \
Use only the numbered excerpts you are given; they come from meeting transcripts and summaries. \
After each statement, cite the excerpts it comes from by number in square brackets, like [2]. \
If the excerpts don't answer the question, say that the meetings don't seem to cover it. \
Don't guess and don't add facts. Answer in the language of the question, in a few sentences \
or a short list.";

/// The user message: the numbered excerpts, then the question.
pub fn prompt(question: &str, picked: &[Passage]) -> String {
    let mut out = String::from("Excerpts:\n\n");
    for (i, p) in picked.iter().enumerate() {
        let date = p.meeting_date.get(..10).unwrap_or(&p.meeting_date);
        let place = match (p.kind, p.at_seconds) {
            (Kind::Summary, _) => "summary".to_string(),
            (Kind::Transcript, Some(at)) => format!("transcript at {}", clock(at)),
            (Kind::Transcript, None) => "transcript".to_string(),
        };
        out.push_str(&format!(
            "[{}] \"{}\", {}, {}:\n{}\n\n",
            i + 1,
            p.meeting_title.replace('"', "'"),
            date,
            place,
            p.text
        ));
    }
    out.push_str("Question: ");
    out.push_str(question.trim());
    out
}

/// The excerpt numbers the answer cites, from 1 to `count`, in order and without repeats.
/// Reads `[2]`, `[2, 3]` and `[2][3]`.
pub fn cited(answer: &str, count: usize) -> Vec<usize> {
    let mut out = vec![];
    let mut rest = answer;
    while let Some(open) = rest.find('[') {
        rest = &rest[open + 1..];
        let Some(close) = rest.find(']') else { break };
        let inside = &rest[..close];
        if inside.len() <= 40 {
            for part in inside.split([',', ';']) {
                if let Ok(n) = part.trim().parse::<usize>() {
                    if (1..=count).contains(&n) && !out.contains(&n) {
                        out.push(n);
                    }
                }
            }
        }
        rest = &rest[close..];
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn piece(meeting: &str, date: &str, at: f64, text: &str) -> Piece {
        Piece {
            meeting_id: meeting.into(),
            meeting_title: format!("Meeting {}", meeting),
            meeting_date: date.into(),
            kind: Kind::Transcript,
            at_seconds: Some(at),
            text: text.into(),
        }
    }

    #[test]
    fn question_words_drop_filler_and_endings() {
        assert_eq!(
            query_terms("What did we decide about the budgets for Q3?"),
            vec!["decid", "budget", "q3"]
        );
        assert_eq!(
            query_terms("Who's handling the hiring plan? Don't guess."),
            vec!["handl", "hire", "plan", "guess"]
        );
        assert!(query_terms("what did they say?").is_empty());
        assert_eq!(query_terms("budget budget Budgets"), vec!["budget"]);
    }

    #[test]
    fn search_fragments_are_in_every_form() {
        for word in [
            "hiring",
            "hire",
            "hired",
            "companies",
            "company",
            "decided",
            "notes",
            "budgets",
            "creating",
        ] {
            let fragment = search_fragment(&stem(word)).to_string();
            assert!(
                word.to_lowercase().contains(&fragment),
                "{word} lacks {fragment}"
            );
        }
        assert_eq!(search_fragment("me"), "me");
        assert_eq!(search_fragment("café"), "café");
    }

    #[test]
    fn stems_match_across_forms() {
        assert_eq!(stem("Budgets"), "budget");
        assert_eq!(stem("planning"), "plan");
        assert_eq!(stem("planned"), "plan");
        assert_eq!(stem("hiring"), stem("hire"));
        assert_eq!(stem("decided"), stem("decide"));
        assert_eq!(stem("noting"), stem("notes"));
        assert_eq!(stem("companies"), stem("company"));
        assert_eq!(stem("meeting"), "meet");
        assert_eq!(stem("Café"), "café");
        assert_eq!(stem("process"), "process");
        assert_eq!(stem("Anna's"), "anna");
        assert_eq!(stem("is"), "is");
    }

    #[test]
    fn lines_group_into_passages_per_meeting() {
        let long = "word ".repeat(130);
        let list = passages(vec![
            piece("a", "2026-12-01", 0.0, "first line"),
            piece("a", "2026-12-01", 5.0, "second line"),
            piece("a", "2026-12-01", 9.0, &long),
            piece("b", "2026-12-02", 0.0, "other meeting"),
            piece("b", "2026-12-02", 3.0, "   "),
        ]);
        assert_eq!(list.len(), 3);
        assert_eq!(list[0].text, "first line second line");
        assert_eq!(list[0].at_seconds, Some(0.0));
        assert_eq!(list[1].at_seconds, Some(9.0));
        assert_eq!(list[2].meeting_id, "b");
    }

    #[test]
    fn rare_words_rank_first_and_misses_drop() {
        let list = passages(vec![
            piece(
                "a",
                "2026-12-01",
                0.0,
                "we talked about the budget and the budget again",
            ),
            piece(
                "b",
                "2026-12-02",
                0.0,
                &format!("{} the budget for the offsite in Lisbon", "x ".repeat(130)),
            ),
            piece(
                "c",
                "2026-12-03",
                0.0,
                &format!("{} nothing relevant here", "y ".repeat(130)),
            ),
        ]);
        let ranked = rank(list, &query_terms("Lisbon offsite budget"));
        assert_eq!(ranked.len(), 2);
        assert_eq!(ranked[0].meeting_id, "b");
        assert!(ranked.iter().all(|p| p.meeting_id != "c"));
    }

    #[test]
    fn equal_scores_prefer_the_newer_meeting() {
        let list = passages(vec![
            piece("old", "2026-01-01", 0.0, "roadmap review"),
            piece("new", "2026-12-01", 0.0, "roadmap review"),
        ]);
        let ranked = rank(list, &query_terms("roadmap"));
        assert_eq!(ranked[0].meeting_id, "new");
    }

    #[test]
    fn picking_respects_budget_and_spreads_meetings() {
        let mut ranked = vec![];
        for i in 0..6 {
            ranked.push(Passage {
                meeting_id: if i < 5 { "a".into() } else { "b".into() },
                meeting_title: "t".into(),
                meeting_date: "2026-12-01".into(),
                kind: Kind::Transcript,
                at_seconds: None,
                text: "w".repeat(400),
                score: 10.0 - i as f64,
            });
        }
        let picked = pick(ranked.clone(), 10_000, 8);
        assert_eq!(picked.len(), PER_MEETING + 1);
        assert_eq!(picked.last().unwrap().meeting_id, "b");
        assert_eq!(pick(ranked.clone(), 250, 8).len(), 2);
        assert_eq!(pick(ranked, 10_000, 1).len(), 1);
    }

    #[test]
    fn summaries_split_into_paragraphs_with_their_heading() {
        let paragraphs = summary_paragraphs(
            "# Notes\n\n## Decisions\n- Ship on **Friday**\n- Hire two\n\n## Empty\n",
        );
        assert_eq!(paragraphs, vec!["Decisions: Ship on Friday Hire two"]);
        assert_eq!(
            summary_paragraphs("Plain text\nmore\n\nNext"),
            vec!["Plain text more", "Next"]
        );
    }

    #[test]
    fn prompt_numbers_excerpts_with_their_place() {
        let picked = vec![Passage {
            meeting_id: "a".into(),
            meeting_title: "Weekly \"sync\"".into(),
            meeting_date: "2026-12-01T09:00:00Z".into(),
            kind: Kind::Transcript,
            at_seconds: Some(3725.0),
            text: "We ship Friday.".into(),
            score: 1.0,
        }];
        let text = prompt(" When do we ship? ", &picked);
        assert!(text.contains(
            "[1] \"Weekly 'sync'\", 2026-12-01, transcript at 1:02:05:\nWe ship Friday."
        ));
        assert!(text.ends_with("Question: When do we ship?"));
    }

    #[test]
    fn citations_are_read_in_any_form() {
        assert_eq!(
            cited("Friday [2]. Also [1, 3][3] and [9] and [x].", 3),
            vec![2, 1, 3]
        );
        assert_eq!(cited("no citations", 3), Vec::<usize>::new());
        assert_eq!(cited("unclosed [1", 3), Vec::<usize>::new());
    }

    #[test]
    fn clock_formats() {
        assert_eq!(clock(65.4), "1:05");
        assert_eq!(clock(3725.0), "1:02:05");
        assert_eq!(clock(-3.0), "0:00");
    }
}
