//! Synthetic meeting text, for making test audio with macOS `say`.
//! The names, projects and numbers are made up and repeat in varied sentences,
//! like a long working meeting. Each turn of one to four sentences ends with a
//! pause of 0.6 to 1.5 seconds in `say`'s markup (`[[slnc 900]]`), as people
//! pause between speakers; without pauses voice detection would cut the hour
//! into a few very long segments.

const PEOPLE: [&str; 6] = ["Alex", "Priya", "Jordan", "Mei", "Sam", "Tomas"];
const TOPICS: [&str; 10] = [
    "the onboarding redesign",
    "the support backlog",
    "the spring release",
    "the hiring plan",
    "the travel budget",
    "the customer survey",
    "the billing migration",
    "the partner workshop",
    "the office move",
    "the security review",
];
const DAYS: [&str; 5] = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];
const TEMPLATES: [&str; 16] = [
    "{p} gave an update on {t} and said the first draft is about {n} percent done.",
    "{p} asked whether {t} could move to {d}, because two people are away next week.",
    "We agreed that {p} owns {t} from now on and will report back on {d}.",
    "{p} thinks {t} needs another {n} hours of work before anyone outside the team sees it.",
    "There was some concern that {t} depends on a vendor who has not replied yet.",
    "{p} suggested splitting {t} into two smaller pieces so the first one can ship sooner.",
    "The numbers for {t} came in at {n} thousand, a little under what we planned.",
    "{p} will write a short note on {t} and share it with everyone before {d}.",
    "Nobody objected, so the decision on {t} stands for now.",
    "{p} reminded everyone that the deadline for {t} is the end of the month.",
    "We spent a few minutes on {t}, mostly about who should review it.",
    "{p} and {q} will pair on {t} on {d} morning.",
    "The main risk with {t} is that the scope keeps growing.",
    "{p} said customers mentioned {t} {n} times in the last two weeks.",
    "Action item: {p} sends the updated plan for {t} by {d}.",
    "{q} disagreed a little and said {t} should wait until the survey results are in.",
];

/// Roughly `words` words of meeting text, the same every run.
pub fn meeting_text(words: usize) -> String {
    let mut seed: u64 = 0x5eed_2026;
    let mut next = |n: usize| {
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        ((seed >> 33) as usize) % n
    };
    let mut text = String::new();
    let mut count = 0;
    let mut turn_left = 1 + next(4);
    while count < words {
        let p = PEOPLE[next(PEOPLE.len())];
        let mut q = PEOPLE[next(PEOPLE.len())];
        if q == p {
            q = PEOPLE[(PEOPLE.iter().position(|x| *x == p).unwrap() + 1) % PEOPLE.len()];
        }
        let sentence = TEMPLATES[next(TEMPLATES.len())]
            .replace("{p}", p)
            .replace("{q}", q)
            .replace("{t}", TOPICS[next(TOPICS.len())])
            .replace("{d}", DAYS[next(DAYS.len())])
            .replace("{n}", &(5 + next(90)).to_string());
        count += sentence.split_whitespace().count();
        text.push_str(&sentence);
        turn_left -= 1;
        if turn_left == 0 {
            text.push_str(&format!(" [[slnc {}]]\n", 600 + 100 * next(10)));
            turn_left = 1 + next(4);
        } else {
            text.push(' ');
        }
    }
    text
}

#[cfg(test)]
mod tests {
    #[test]
    fn has_the_requested_length_and_is_stable() {
        let text = super::meeting_text(1_000);
        let words = text.split_whitespace().filter(|w| !w.starts_with("[[") && !w.ends_with("]]")).count();
        assert!((1_000..1_030).contains(&words), "{words}");
        assert!(text.matches("[[slnc ").count() > 15);
        assert_eq!(text, super::meeting_text(1_000));
    }
}
