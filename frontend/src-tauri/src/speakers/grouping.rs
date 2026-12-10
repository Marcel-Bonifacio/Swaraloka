//! Grouping lines by voice: each line's voice is a vector from the voice model, lines whose
//! vectors point the same way are the same person, and groups are matched against the
//! people named in earlier meetings.

/// Length of a voice vector.
pub const VOICE_DIMS: usize = 256;

/// Groups of lines this alike on average (cosine similarity, -1 to 1) or more count as one
/// voice. Splitting one person in two is the safer mistake: naming both groups the same merges
/// them, while two people in one group means fixing lines one by one.
pub const SAME_VOICE: f32 = 0.5;

/// A group must be this close to a named person's voice to be given their name.
pub const KNOWN_VOICE: f32 = 0.55;

pub fn normalize(v: &mut [f32]) {
    let norm = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm > 0.0 {
        v.iter_mut().for_each(|x| *x /= norm);
    }
}

pub fn similarity(a: &[f32], b: &[f32]) -> f32 {
    let dot: f32 = a.iter().zip(b).map(|(x, y)| x * y).sum();
    let na = a.iter().map(|x| x * x).sum::<f32>().sqrt();
    let nb = b.iter().map(|x| x * x).sum::<f32>().sqrt();
    if na == 0.0 || nb == 0.0 {
        0.0
    } else {
        dot / (na * nb)
    }
}

/// Average of the vectors, weighted, normalized to length 1.
pub fn centroid<'a>(voices: impl IntoIterator<Item = (&'a [f32], f32)>) -> Vec<f32> {
    let mut sum = vec![0f32; VOICE_DIMS];
    for (voice, weight) in voices {
        for (s, v) in sum.iter_mut().zip(voice) {
            *s += v * weight;
        }
    }
    normalize(&mut sum);
    sum
}

/// Groups voices so that every pair of groups is less alike than `threshold` on average
/// (agglomerative clustering with average linkage). Returns a group number per voice,
/// numbered by first appearance.
pub fn group(voices: &[Vec<f32>], threshold: f32) -> Vec<usize> {
    let n = voices.len();
    if n == 0 {
        return vec![];
    }
    // Average similarity between groups, kept up to date as groups merge (Lance-Williams).
    let mut sim: Vec<Vec<f32>> = (0..n)
        .map(|i| (0..n).map(|j| similarity(&voices[i], &voices[j])).collect())
        .collect();
    let mut size = vec![1usize; n];
    let mut alive = vec![true; n];
    let mut parent: Vec<usize> = (0..n).collect();
    loop {
        let mut best: Option<(f32, usize, usize)> = None;
        for a in 0..n {
            if !alive[a] {
                continue;
            }
            for b in (a + 1)..n {
                if alive[b] && best.map_or(true, |(s, _, _)| sim[a][b] > s) {
                    best = Some((sim[a][b], a, b));
                }
            }
        }
        let Some((s, a, b)) = best else { break };
        if s < threshold {
            break;
        }
        let (sa, sb) = (size[a] as f32, size[b] as f32);
        for c in 0..n {
            if alive[c] && c != a && c != b {
                let merged = (sa * sim[a][c] + sb * sim[b][c]) / (sa + sb);
                sim[a][c] = merged;
                sim[c][a] = merged;
            }
        }
        size[a] += size[b];
        alive[b] = false;
        parent[b] = a;
    }
    let root = |mut i: usize| {
        while parent[i] != i {
            i = parent[i];
        }
        i
    };
    let mut numbers: Vec<Option<usize>> = vec![None; n];
    let mut next = 0;
    (0..n)
        .map(|i| {
            let r = root(i);
            *numbers[r].get_or_insert_with(|| {
                next += 1;
                next - 1
            })
        })
        .collect()
}

/// Gives groups the names of known people whose voices they match. Each person goes to at
/// most one group, the closest first. `groups` and `people` are voice centroids; returns the
/// index of the matched person per group.
pub fn match_people(
    groups: &[Vec<f32>],
    people: &[Vec<f32>],
    threshold: f32,
) -> Vec<Option<usize>> {
    let mut pairs: Vec<(f32, usize, usize)> = vec![];
    for (g, gv) in groups.iter().enumerate() {
        for (p, pv) in people.iter().enumerate() {
            let s = similarity(gv, pv);
            if s >= threshold {
                pairs.push((s, g, p));
            }
        }
    }
    pairs.sort_by(|a, b| b.0.total_cmp(&a.0));
    let mut out = vec![None; groups.len()];
    let mut taken = vec![false; people.len()];
    for (_, g, p) in pairs {
        if out[g].is_none() && !taken[p] {
            out[g] = Some(p);
            taken[p] = true;
        }
    }
    out
}

/// A person's voice after hearing `added` more lines whose average is `new`.
pub fn blend(old: Option<(&[f32], u32)>, new: &[f32], added: u32) -> Vec<f32> {
    match old {
        Some((voice, count)) if voice.len() == VOICE_DIMS && count > 0 => {
            centroid([(voice, count as f32), (new, added as f32)])
        }
        _ => {
            let mut v = new.to_vec();
            normalize(&mut v);
            v
        }
    }
}

/// Lines beyond this many are not grouped directly (grouping time grows with the cube of the
/// count); the longest lines are grouped and each other line joins the closest group.
pub const MAX_GROUPED: usize = 1500;

/// Who a line is, as decided by `plan`.
#[derive(Debug, Clone, PartialEq)]
pub enum Who {
    /// One of the known people, by index into the list passed in.
    Person(usize),
    /// An unnamed voice, numbered from 1 in order of its first line.
    Speaker(i64),
}

/// Decides who said each line from the lines' voices and lengths (seconds) and the voices of
/// people named before.
pub fn plan(voices: &[Vec<f32>], lengths: &[f32], people: &[Vec<f32>]) -> Vec<Who> {
    plan_with(voices, lengths, people, MAX_GROUPED)
}

fn plan_with(
    voices: &[Vec<f32>],
    lengths: &[f32],
    people: &[Vec<f32>],
    max_grouped: usize,
) -> Vec<Who> {
    let n = voices.len();
    if n == 0 {
        return vec![];
    }
    let mut chosen: Vec<usize> = (0..n).collect();
    if n > max_grouped {
        chosen.sort_by(|&a, &b| lengths[b].total_cmp(&lengths[a]));
        chosen.truncate(max_grouped);
        chosen.sort_unstable();
    }
    let chosen_voices: Vec<Vec<f32>> = chosen.iter().map(|&i| voices[i].clone()).collect();
    let chosen_groups = group(&chosen_voices, SAME_VOICE);
    let group_count = chosen_groups.iter().max().map_or(0, |m| m + 1);

    let mut groups: Vec<Option<usize>> = vec![None; n];
    for (k, &i) in chosen.iter().enumerate() {
        groups[i] = Some(chosen_groups[k]);
    }
    let centroids: Vec<Vec<f32>> = (0..group_count)
        .map(|g| {
            centroid(
                (0..n)
                    .filter(|&i| groups[i] == Some(g))
                    .map(|i| (voices[i].as_slice(), lengths[i].max(0.1))),
            )
        })
        .collect();
    for i in 0..n {
        if groups[i].is_none() {
            groups[i] = (0..group_count).max_by(|&a, &b| {
                similarity(&voices[i], &centroids[a])
                    .total_cmp(&similarity(&voices[i], &centroids[b]))
            });
        }
    }

    let matched = match_people(&centroids, people, KNOWN_VOICE);
    let mut numbers: Vec<Option<i64>> = vec![None; group_count];
    let mut next = 1;
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let g = groups[i].unwrap_or(0);
        out.push(match matched[g] {
            Some(person) => Who::Person(person),
            None => {
                let number = *numbers[g].get_or_insert_with(|| {
                    next += 1;
                    next - 1
                });
                Who::Speaker(number)
            }
        });
    }
    out
}

pub fn to_blob(voice: &[f32]) -> Vec<u8> {
    voice.iter().flat_map(|v| v.to_le_bytes()).collect()
}

pub fn from_blob(blob: &[u8]) -> Option<Vec<f32>> {
    if blob.len() != VOICE_DIMS * 4 {
        return None;
    }
    Some(
        blob.chunks_exact(4)
            .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
            .collect(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A unit vector near axis `axis`, nudged by `jitter` along axis `jitter_axis`.
    fn voice(axis: usize, jitter: f32, jitter_axis: usize) -> Vec<f32> {
        let mut v = vec![0f32; VOICE_DIMS];
        v[axis] = 1.0;
        v[jitter_axis] += jitter;
        normalize(&mut v);
        v
    }

    #[test]
    fn groups_alike_voices_and_numbers_by_first_line() {
        let voices = vec![
            voice(5, 0.2, 100),
            voice(9, 0.3, 101),
            voice(5, 0.4, 102),
            voice(9, 0.1, 103),
            voice(5, 0.0, 0),
        ];
        assert_eq!(group(&voices, SAME_VOICE), vec![0, 1, 0, 1, 0]);
    }

    #[test]
    fn distinct_voices_stay_apart() {
        let voices: Vec<_> = (0..4).map(|i| voice(i * 10, 0.0, 0)).collect();
        assert_eq!(group(&voices, SAME_VOICE), vec![0, 1, 2, 3]);
        assert!(group(&[], SAME_VOICE).is_empty());
        assert_eq!(group(&[voice(1, 0.0, 0)], SAME_VOICE), vec![0]);
    }

    #[test]
    fn matches_each_person_once_closest_first() {
        let ana = voice(5, 0.0, 0);
        let ben = voice(9, 0.0, 0);
        let groups = vec![voice(5, 0.6, 50), voice(5, 0.1, 51), voice(30, 0.0, 0)];
        assert_eq!(
            match_people(&groups, &[ana, ben], KNOWN_VOICE),
            vec![None, Some(0), None]
        );
    }

    #[test]
    fn blending_moves_toward_new_lines() {
        let old = voice(5, 0.0, 0);
        let new = voice(6, 0.0, 0);
        let mixed = blend(Some((&old, 3)), &new, 1);
        assert!(similarity(&mixed, &old) > similarity(&mixed, &new));
        assert!((mixed.iter().map(|x| x * x).sum::<f32>() - 1.0).abs() < 1e-4);
        assert_eq!(blend(None, &new, 2), new);
    }

    #[test]
    fn plans_known_people_and_numbers_the_rest() {
        let ana = voice(5, 0.0, 0);
        let voices = vec![
            voice(9, 0.1, 100),
            voice(5, 0.2, 101),
            voice(30, 0.1, 102),
            voice(9, 0.2, 103),
            voice(5, 0.1, 104),
        ];
        let lengths = vec![2.0; 5];
        assert_eq!(
            plan(&voices, &lengths, &[ana]),
            vec![
                Who::Speaker(1),
                Who::Person(0),
                Who::Speaker(2),
                Who::Speaker(1),
                Who::Person(0)
            ]
        );
        assert!(plan(&[], &[], &[]).is_empty());
    }

    #[test]
    fn lines_past_the_limit_join_the_closest_group() {
        let voices = vec![
            voice(5, 0.1, 100),
            voice(9, 0.1, 101),
            voice(5, 0.3, 102),
            voice(9, 0.3, 103),
        ];
        // Only the two longest (one per voice) are grouped; the others join the nearest.
        let lengths = vec![5.0, 5.0, 1.0, 1.0];
        assert_eq!(
            plan_with(&voices, &lengths, &[], 2),
            vec![
                Who::Speaker(1),
                Who::Speaker(2),
                Who::Speaker(1),
                Who::Speaker(2)
            ]
        );
    }

    #[test]
    fn blobs_round_trip() {
        let v = voice(7, 0.3, 8);
        assert_eq!(from_blob(&to_blob(&v)).unwrap(), v);
        assert!(from_blob(&[0u8; 12]).is_none());
    }
}
