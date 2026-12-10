//! Which side of a call a line came from: the microphone (you) or the computer's sound (the
//! other people). The pipeline records how loud each side was in every mixed window, on the
//! same timeline as the speech detector, and a finished line takes the side that was louder.

use std::collections::VecDeque;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SpeakerSource {
    Microphone,
    System,
}

impl SpeakerSource {
    /// As stored in `transcripts.speaker`.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Microphone => "mic",
            Self::System => "system",
        }
    }
}

/// Share of a line's energy the computer's sound needs for the line to count as the other
/// people. Without headphones the microphone also hears them, so the microphone side is never
/// silent while they talk; when you talk, the computer's sound is close to silent.
const SYSTEM_SHARE: f64 = 0.35;

/// How much history is kept, in ms. Longer than any line plus the detector's delay.
const KEEP_MS: f64 = 300_000.0;

#[derive(Debug, Default)]
pub struct SourceMeter {
    /// (start ms, end ms, microphone energy, system energy), oldest first.
    windows: VecDeque<(f64, f64, f64, f64)>,
    fed_ms: f64,
}

fn energy(samples: &[f32]) -> f64 {
    samples.iter().map(|s| (*s as f64) * (*s as f64)).sum()
}

impl SourceMeter {
    /// Records one mixed window, in the order the windows reach the speech detector.
    pub fn record(&mut self, mic: &[f32], system: &[f32], sample_rate: u32) {
        let len = mic.len().max(system.len());
        if len == 0 || sample_rate == 0 {
            return;
        }
        let start = self.fed_ms;
        self.fed_ms += len as f64 * 1000.0 / sample_rate as f64;
        self.windows
            .push_back((start, self.fed_ms, energy(mic), energy(system)));
        while self
            .windows
            .front()
            .is_some_and(|w| w.1 < self.fed_ms - KEEP_MS)
        {
            self.windows.pop_front();
        }
    }

    /// The side a line between `start_ms` and `end_ms` came from, if either side made a sound.
    pub fn source(&self, start_ms: f64, end_ms: f64) -> Option<SpeakerSource> {
        let (mut mic, mut system) = (0.0, 0.0);
        for &(ws, we, m, s) in &self.windows {
            let overlap = we.min(end_ms) - ws.max(start_ms);
            if overlap <= 0.0 || we <= ws {
                continue;
            }
            let part = overlap / (we - ws);
            mic += m * part;
            system += s * part;
        }
        let total = mic + system;
        if total <= 1e-9 {
            return None;
        }
        Some(if system / total >= SYSTEM_SHARE {
            SpeakerSource::System
        } else {
            SpeakerSource::Microphone
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(len: usize, level: f32) -> Vec<f32> {
        (0..len)
            .map(|i| if i % 2 == 0 { level } else { -level })
            .collect()
    }

    #[test]
    fn picks_the_louder_side() {
        let mut meter = SourceMeter::default();
        // 0–1000 ms you talk, 1000–2000 ms they talk and your microphone hears them faintly.
        for _ in 0..10 {
            meter.record(&tone(1600, 0.3), &tone(1600, 0.0), 16_000);
        }
        for _ in 0..10 {
            meter.record(&tone(1600, 0.1), &tone(1600, 0.3), 16_000);
        }
        assert_eq!(meter.source(0.0, 1000.0), Some(SpeakerSource::Microphone));
        assert_eq!(meter.source(1000.0, 2000.0), Some(SpeakerSource::System));
        assert_eq!(meter.source(5000.0, 6000.0), None);
    }

    #[test]
    fn counts_partial_windows_by_overlap() {
        let mut meter = SourceMeter::default();
        meter.record(&tone(16_000, 0.3), &tone(16_000, 0.0), 16_000);
        meter.record(&tone(16_000, 0.0), &tone(16_000, 0.3), 16_000);
        assert_eq!(meter.source(0.0, 1400.0), Some(SpeakerSource::Microphone));
        assert_eq!(meter.source(600.0, 2000.0), Some(SpeakerSource::System));
    }

    #[test]
    fn follows_the_sample_rate_and_forgets_old_windows() {
        let mut meter = SourceMeter::default();
        meter.record(&tone(48_000, 0.3), &[], 48_000);
        assert_eq!(meter.source(900.0, 1000.0), Some(SpeakerSource::Microphone));
        for _ in 0..400 {
            meter.record(&tone(48_000, 0.0), &tone(48_000, 0.0), 48_000);
        }
        assert_eq!(meter.source(0.0, 1000.0), None);
    }
}
