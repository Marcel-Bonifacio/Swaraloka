//! Custom vocabulary: names and terms that transcripts should spell the way you do.
//!
//! Whisper gets the terms as a prompt, which steers it towards those spellings. Every engine's
//! output is then corrected: a whole-word match of a term, or of one of its "heard as"
//! spellings, is replaced with the term as written.

use serde::{Deserialize, Serialize};

pub const MAX_WORDS: usize = 200;
pub const MAX_LEN: usize = 60;
pub const MAX_HEARD_AS: usize = 10;
/// Whisper reads at most about 220 prompt tokens; this many characters stays under that for
/// most languages. Terms past the limit are still corrected, just not prompted.
const PROMPT_CHARS: usize = 600;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Word {
    pub term: String,
    pub heard_as: Vec<String>,
}

fn tidy(text: &str) -> String {
    let joined = text.split_whitespace().collect::<Vec<_>>().join(" ");
    joined
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_LEN)
        .collect()
}

/// Trims, drops empty and duplicate entries, and applies the limits.
pub fn clean(words: Vec<Word>) -> Vec<Word> {
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for word in words {
        let term = tidy(&word.term);
        if term.is_empty() || !seen.insert(term.to_lowercase()) {
            continue;
        }
        let mut heard = std::collections::HashSet::new();
        let heard_as = word
            .heard_as
            .iter()
            .map(|h| tidy(h))
            .filter(|h| h.chars().count() >= 2 && h.to_lowercase() != term.to_lowercase())
            .filter(|h| heard.insert(h.to_lowercase()))
            .take(MAX_HEARD_AS)
            .collect();
        out.push(Word { term, heard_as });
        if out.len() == MAX_WORDS {
            break;
        }
    }
    out
}

struct Pattern {
    lower: Vec<char>,
    term: String,
    /// The term itself rather than one of its other spellings.
    is_term: bool,
}

/// The vocabulary ready to use: the Whisper prompt and the corrections.
#[derive(Default)]
pub struct Prepared {
    prompt: Option<String>,
    prompt_norm: String,
    patterns: Vec<Pattern>,
}

fn lower(text: &str) -> Vec<char> {
    text.chars().flat_map(char::to_lowercase).collect()
}

/// Lower case, letters, digits, spaces and commas only, for spotting a repeated prompt.
fn normalize(text: &str) -> String {
    let kept: String = text
        .chars()
        .flat_map(char::to_lowercase)
        .map(|c| {
            if c.is_alphanumeric() || c == ',' {
                c
            } else {
                ' '
            }
        })
        .collect();
    kept.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .replace(" ,", ",")
}

impl Prepared {
    pub fn new(words: &[Word]) -> Self {
        let mut prompt = String::new();
        for word in words {
            let next = if prompt.is_empty() {
                word.term.clone()
            } else {
                format!("{prompt}, {}", word.term)
            };
            if next.chars().count() > PROMPT_CHARS {
                break;
            }
            prompt = next;
        }
        let prompt = (!prompt.is_empty()).then(|| format!("{prompt}."));

        let mut patterns: Vec<Pattern> = words
            .iter()
            .flat_map(|w| {
                std::iter::once((&w.term, true))
                    .chain(w.heard_as.iter().map(|h| (h, false)))
                    .map(|(spelling, is_term)| Pattern {
                        lower: lower(spelling),
                        term: w.term.clone(),
                        is_term,
                    })
            })
            .filter(|p| !p.lower.is_empty())
            .collect();
        // Longest first, so "Ana Lima" wins over "Ana".
        patterns.sort_by(|a, b| b.lower.len().cmp(&a.lower.len()));

        Prepared {
            prompt_norm: prompt.as_deref().map(normalize).unwrap_or_default(),
            prompt,
            patterns,
        }
    }

    pub fn prompt(&self) -> Option<&str> {
        self.prompt.as_deref()
    }

    /// Replaces whole-word matches of each term and its other spellings with the term. The term
    /// itself is not re-capitalised when only its first letter differs: a name like Will or May
    /// is also an ordinary word.
    pub fn apply(&self, text: &str) -> String {
        if self.patterns.is_empty() {
            return text.to_string();
        }
        let chars: Vec<char> = text.chars().collect();
        let mut out = String::with_capacity(text.len());
        let mut i = 0;
        while i < chars.len() {
            let at_start = i == 0 || !joins_words(chars[i - 1]);
            let found = at_start
                .then(|| {
                    self.patterns.iter().find_map(|p| {
                        let end = match_at(&chars, i, &p.lower)?;
                        let at_end = end == chars.len() || !joins_words(chars[end]);
                        let ordinary_word =
                            p.is_term && only_first_letter_differs(&chars[i..end], &p.term);
                        (at_end && !ordinary_word).then_some((end, &p.term))
                    })
                })
                .flatten();
            match found {
                Some((end, term)) => {
                    out.push_str(term);
                    i = end;
                }
                None => {
                    out.push(chars[i]);
                    i += 1;
                }
            }
        }
        out
    }

    /// Whisper sometimes repeats its prompt when it hears only noise. A result that is the whole
    /// prompt, or a run of three or more of its terms in prompt order, is treated as that, not as
    /// speech. Shorter runs are kept: "Ana, Ben" is more likely said than echoed.
    pub fn is_prompt_echo(&self, text: &str) -> bool {
        if self.prompt.is_none() {
            return false;
        }
        let norm = normalize(text);
        let said: Vec<&str> = norm
            .split(',')
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .collect();
        if said.is_empty() {
            return false;
        }
        let prompt: Vec<&str> = self.prompt_norm.split(',').map(str::trim).collect();
        said == prompt
            || (said.len() >= 3 && prompt.windows(said.len()).any(|run| run == said.as_slice()))
    }
}

/// Whether a character continues a word, so a term can't start or end next to it. Scripts written
/// without spaces between words (Chinese, Japanese, Thai and similar) never do, or a term in
/// running text there would never be found.
fn joins_words(c: char) -> bool {
    c.is_alphanumeric()
        && !matches!(c as u32,
            0x0E00..=0x0EFF // Thai, Lao
            | 0x1000..=0x109F // Myanmar
            | 0x1780..=0x17FF // Khmer
            | 0x3040..=0x30FF // Hiragana, Katakana
            | 0x31F0..=0x31FF // Katakana extensions
            | 0x3400..=0x4DBF // CJK extension A
            | 0x4E00..=0x9FFF // CJK ideographs
            | 0xF900..=0xFAFF // CJK compatibility ideographs
            | 0xFF66..=0xFF9F // Half-width katakana
            | 0x20000..=0x3134F // CJK extensions B to G
        )
}

/// True when `found` is `term` with only the case of its first letter changed, and the term reads
/// like a capitalised word (Will, Mark), not a code such as C++ or Q3.
fn only_first_letter_differs(found: &[char], term: &str) -> bool {
    let term: Vec<char> = term.chars().collect();
    found.len() == term.len()
        && found.first() != term.first()
        && found[1..] == term[1..]
        && term[1..].iter().any(|c| c.is_lowercase())
}

/// The index just past a case-insensitive match of `pattern` starting at `start`.
fn match_at(chars: &[char], start: usize, pattern: &[char]) -> Option<usize> {
    let mut p = 0;
    let mut i = start;
    while p < pattern.len() {
        let c = chars.get(i)?;
        for lc in c.to_lowercase() {
            if pattern.get(p) != Some(&lc) {
                return None;
            }
            p += 1;
        }
        i += 1;
    }
    Some(i)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn word(term: &str, heard_as: &[&str]) -> Word {
        Word {
            term: term.into(),
            heard_as: heard_as.iter().map(|s| s.to_string()).collect(),
        }
    }

    #[test]
    fn clean_trims_dedupes_and_limits() {
        let cleaned = clean(vec![
            word(
                "  Swaraloka  ",
                &["swara loka", "SWARA LOKA", "x", "swaraloka"],
            ),
            word("swaraloka", &[]),
            word("   ", &["ignored"]),
            word(&"a".repeat(80), &[]),
        ]);
        assert_eq!(cleaned.len(), 2);
        assert_eq!(cleaned[0], word("Swaraloka", &["swara loka"]));
        assert_eq!(cleaned[1].term.chars().count(), MAX_LEN);

        let many: Vec<Word> = (0..300).map(|i| word(&format!("term{i}"), &[])).collect();
        assert_eq!(clean(many).len(), MAX_WORDS);
    }

    #[test]
    fn corrects_case_and_other_spellings_as_whole_words() {
        let v = Prepared::new(&[
            word("Swaraloka", &["swara loka", "sward loca"]),
            word("Ana Lima", &["anna lima"]),
            word("Ana", &[]),
            word("C++", &[]),
        ]);
        assert_eq!(
            v.apply("I opened swara loka, then SWARALOKA's settings."),
            "I opened Swaraloka, then Swaraloka's settings."
        );
        assert_eq!(v.apply("Anna Lima and ANA met."), "Ana Lima and Ana met.");
        // A name that is also a word is left alone when only its first letter differs.
        let names = Prepared::new(&[word("Will", &[]), word("May", &["mae"])]);
        assert_eq!(
            names.apply("I will go in may, said mae"),
            "I will go in may, said May"
        );
        // Not inside other words.
        assert_eq!(v.apply("banana and analysis"), "banana and analysis");
        assert_eq!(v.apply("we use c++ daily"), "we use C++ daily");
        assert_eq!(v.apply(""), "");
        assert_eq!(Prepared::new(&[]).apply("unchanged"), "unchanged");
    }

    #[test]
    fn handles_letters_that_change_length_in_lower_case() {
        let v = Prepared::new(&[word("İstanbul", &[]), word("Élodie", &[])]);
        assert_eq!(
            v.apply("we flew to İSTANBUL with ÉLODIE"),
            "we flew to İstanbul with Élodie"
        );
        assert_eq!(v.apply("İ"), "İ");
    }

    #[test]
    fn prompt_lists_terms_within_the_limit() {
        assert_eq!(Prepared::new(&[]).prompt(), None);
        let v = Prepared::new(&[word("Swaraloka", &["swara loka"]), word("Ana Lima", &[])]);
        assert_eq!(v.prompt(), Some("Swaraloka, Ana Lima."));

        let many: Vec<Word> = (0..200)
            .map(|i| word(&format!("Term number {i}"), &[]))
            .collect();
        let prompt = Prepared::new(&many).prompt().unwrap().to_string();
        assert!(prompt.chars().count() <= PROMPT_CHARS + 1);
        assert!(prompt.starts_with("Term number 0, Term number 1,"));
    }

    #[test]
    fn spots_a_repeated_prompt_but_not_real_speech() {
        let v = Prepared::new(&[
            word("Swaraloka", &[]),
            word("Kubernetes", &[]),
            word("Ana Lima", &[]),
        ]);
        assert!(v.is_prompt_echo("Swaraloka, Kubernetes, Ana Lima."));
        assert!(v.is_prompt_echo(" swaraloka, kubernetes, ana lima"));
        // Two terms may well be speech, and pieces of terms are never an echo.
        assert!(!v.is_prompt_echo("Kubernetes, Ana Lima."));
        assert!(!v.is_prompt_echo("loka, kubernetes, ana"));
        assert!(!v.is_prompt_echo("Ana Lima"));
        assert!(!v.is_prompt_echo("Kubernetes"));
        assert!(!v.is_prompt_echo("We moved Swaraloka to Kubernetes, Ana said."));
        assert!(!v.is_prompt_echo(""));
        assert!(!Prepared::new(&[]).is_prompt_echo("a, b"));

        // With a small vocabulary, only the whole prompt counts.
        let one = Prepared::new(&[word("Swaraloka", &[])]);
        assert!(one.is_prompt_echo("Swaraloka."));
        assert!(!one.is_prompt_echo("Swaraloka is open."));
    }

    #[test]
    fn finds_terms_in_languages_written_without_spaces() {
        let v = Prepared::new(&[word("Tōkyō", &["東京"]), word("Swaraloka", &["スワラロカ"])]);
        assert_eq!(v.apply("私は東京に行った"), "私はTōkyōに行った");
        assert_eq!(v.apply("スワラロカで録音"), "Swaralokaで録音");
        // Latin words still need their own boundaries.
        assert_eq!(v.apply("tokyoite"), "tokyoite");
    }
}
