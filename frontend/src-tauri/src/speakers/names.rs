//! What a line's speaker is called, and which names are allowed.

/// Name shown for a line: the person's name if it has one, else its unnamed voice
/// ("Speaker 2"), else the side of the call it came from. `person` is the name of the line's
/// person, or of "me" for microphone lines.
pub fn speaker_label(
    person: Option<&str>,
    group: Option<i64>,
    source: Option<&str>,
) -> Option<String> {
    if let Some(name) = person.filter(|n| !n.trim().is_empty()) {
        return Some(name.to_string());
    }
    if let Some(group) = group {
        return Some(format!("Speaker {group}"));
    }
    match source {
        Some("mic") => Some("Me".to_string()),
        Some("system") => Some("Others".to_string()),
        _ => None,
    }
}

pub const MAX_NAME_CHARS: usize = 60;

/// A name as typed, tidied: spaces collapsed, at most `MAX_NAME_CHARS` characters, no control
/// characters. `None` when nothing is left.
pub fn clean_name(name: &str) -> Option<String> {
    let cleaned: String = name
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_NAME_CHARS)
        .collect();
    let cleaned = cleaned.trim().to_string();
    (!cleaned.is_empty()).then_some(cleaned)
}

/// Only these values are stored in `transcripts.speaker`.
pub fn clean_source(source: Option<&str>) -> Option<&'static str> {
    match source {
        Some("mic") => Some("mic"),
        Some("system") => Some("system"),
        _ => None,
    }
}

/// A line from before a meeting was transcribed again: its time span, side of the call and person.
pub struct EarlierLine {
    pub start: f64,
    pub end: f64,
    pub source: Option<String>,
    pub person: Option<String>,
}

/// The side of the call and person for a new line: those of the earlier line it overlaps most.
pub fn carry_over(
    earlier: &[EarlierLine],
    start: f64,
    end: f64,
) -> (Option<String>, Option<String>) {
    earlier
        .iter()
        .map(|e| (e.end.min(end) - e.start.max(start), e))
        .filter(|(overlap, _)| *overlap > 0.0)
        .max_by(|a, b| a.0.total_cmp(&b.0))
        .map(|(_, e)| (e.source.clone(), e.person.clone()))
        .unwrap_or((None, None))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn carries_over_from_the_most_overlapping_line() {
        let earlier = vec![
            EarlierLine {
                start: 0.0,
                end: 4.0,
                source: Some("mic".into()),
                person: None,
            },
            EarlierLine {
                start: 4.0,
                end: 9.0,
                source: Some("system".into()),
                person: Some("p1".into()),
            },
        ];
        assert_eq!(
            carry_over(&earlier, 3.0, 7.0),
            (Some("system".into()), Some("p1".into()))
        );
        assert_eq!(carry_over(&earlier, 0.5, 4.5), (Some("mic".into()), None));
        assert_eq!(carry_over(&earlier, 10.0, 12.0), (None, None));
        assert_eq!(carry_over(&[], 0.0, 1.0), (None, None));
    }

    #[test]
    fn labels_in_order_of_precedence() {
        assert_eq!(
            speaker_label(Some("Ana"), Some(2), Some("system")).as_deref(),
            Some("Ana")
        );
        assert_eq!(
            speaker_label(None, Some(2), Some("system")).as_deref(),
            Some("Speaker 2")
        );
        assert_eq!(
            speaker_label(None, None, Some("system")).as_deref(),
            Some("Others")
        );
        assert_eq!(
            speaker_label(Some("Marcel"), None, Some("mic")).as_deref(),
            Some("Marcel")
        );
        assert_eq!(
            speaker_label(None, None, Some("mic")).as_deref(),
            Some("Me")
        );
        assert_eq!(speaker_label(Some("  "), None, None), None);
        assert_eq!(speaker_label(None, None, Some("other")), None);
    }

    #[test]
    fn tidies_names() {
        assert_eq!(clean_name("  Ana   Lima \n").as_deref(), Some("Ana Lima"));
        assert_eq!(clean_name("a\u{0007}b").as_deref(), Some("ab"));
        assert_eq!(clean_name("   "), None);
        assert_eq!(
            clean_name(&"x".repeat(100)).unwrap().chars().count(),
            MAX_NAME_CHARS
        );
    }

    #[test]
    fn stores_only_known_sources() {
        assert_eq!(clean_source(Some("mic")), Some("mic"));
        assert_eq!(clean_source(Some("system")), Some("system"));
        assert_eq!(clean_source(Some("Audio")), None);
        assert_eq!(clean_source(None), None);
    }
}
