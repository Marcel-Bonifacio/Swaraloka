//! Log-mel filterbank features in the form the voice model was trained on: Kaldi's `fbank`
//! with 80 mel bands, 25 ms frames every 10 ms, a Hamming window, and the mean of each band
//! removed over the clip (WeSpeaker's `compute_fbank` followed by `apply_cmvn`).

use realfft::RealFftPlanner;

pub const SAMPLE_RATE: usize = 16_000;
pub const MEL_BANDS: usize = 80;
const FRAME_LENGTH: usize = 400; // 25 ms
const FRAME_SHIFT: usize = 160; // 10 ms
const FFT_SIZE: usize = 512;
const PREEMPHASIS: f32 = 0.97;
const LOW_FREQ: f32 = 20.0;

fn mel(freq: f32) -> f32 {
    1127.0 * (1.0 + freq / 700.0).ln()
}

/// Triangular mel filters over the FFT bins below Nyquist, as Kaldi builds them.
fn mel_filters() -> Vec<Vec<f32>> {
    let bins = FFT_SIZE / 2;
    let bin_width = SAMPLE_RATE as f32 / FFT_SIZE as f32;
    let (low, high) = (mel(LOW_FREQ), mel(SAMPLE_RATE as f32 / 2.0));
    let delta = (high - low) / (MEL_BANDS + 1) as f32;
    (0..MEL_BANDS)
        .map(|band| {
            let left = low + band as f32 * delta;
            let center = left + delta;
            let right = center + delta;
            (0..bins)
                .map(|bin| {
                    let m = mel(bin_width * bin as f32);
                    let up = (m - left) / (center - left);
                    let down = (right - m) / (right - center);
                    up.min(down).max(0.0)
                })
                .collect()
        })
        .collect()
}

/// Features for 16 kHz mono audio in [-1, 1], one row of `MEL_BANDS` per 10 ms frame.
/// Empty when the clip is shorter than one frame.
pub fn fbank(samples: &[f32]) -> Vec<[f32; MEL_BANDS]> {
    if samples.len() < FRAME_LENGTH {
        return vec![];
    }
    let frames = 1 + (samples.len() - FRAME_LENGTH) / FRAME_SHIFT;
    let window: Vec<f32> = (0..FRAME_LENGTH)
        .map(|n| {
            0.54 - 0.46 * (2.0 * std::f32::consts::PI * n as f32 / (FRAME_LENGTH - 1) as f32).cos()
        })
        .collect();
    let filters = mel_filters();
    let fft = RealFftPlanner::<f32>::new().plan_fft_forward(FFT_SIZE);
    let mut input = fft.make_input_vec();
    let mut spectrum = fft.make_output_vec();
    let mut power = vec![0f32; FFT_SIZE / 2];
    let mut out = Vec::with_capacity(frames);
    let mut frame = [0f32; FRAME_LENGTH];

    for f in 0..frames {
        let start = f * FRAME_SHIFT;
        // The model was trained on 16-bit sample values.
        for (i, slot) in frame.iter_mut().enumerate() {
            *slot = samples[start + i] * 32768.0;
        }
        let mean = frame.iter().sum::<f32>() / FRAME_LENGTH as f32;
        frame.iter_mut().for_each(|s| *s -= mean);
        for i in (1..FRAME_LENGTH).rev() {
            frame[i] -= PREEMPHASIS * frame[i - 1];
        }
        frame[0] -= PREEMPHASIS * frame[0];
        input.iter_mut().for_each(|s| *s = 0.0);
        for i in 0..FRAME_LENGTH {
            input[i] = frame[i] * window[i];
        }
        if fft.process(&mut input, &mut spectrum).is_err() {
            return vec![];
        }
        for (bin, slot) in power.iter_mut().enumerate() {
            *slot = spectrum[bin].norm_sqr();
        }
        let mut row = [0f32; MEL_BANDS];
        for (band, weights) in filters.iter().enumerate() {
            let energy: f32 = weights.iter().zip(&power).map(|(w, p)| w * p).sum();
            row[band] = energy.max(f32::EPSILON).ln();
        }
        out.push(row);
    }

    // Remove each band's mean over the clip.
    let mut means = [0f32; MEL_BANDS];
    for row in &out {
        for (m, v) in means.iter_mut().zip(row) {
            *m += v;
        }
    }
    means.iter_mut().for_each(|m| *m /= out.len() as f32);
    for row in &mut out {
        for (v, m) in row.iter_mut().zip(&means) {
            *v -= m;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frame_count_follows_kaldi() {
        assert!(fbank(&vec![0.0; 399]).is_empty());
        assert_eq!(fbank(&vec![0.0; 400]).len(), 1);
        assert_eq!(fbank(&vec![0.0; 16_000]).len(), 98);
    }

    #[test]
    fn each_band_has_zero_mean() {
        let tone: Vec<f32> = (0..16_000)
            .map(|i| (i as f32 * 2.0 * std::f32::consts::PI * 440.0 / 16_000.0).sin() * 0.3)
            .collect();
        let feats = fbank(&tone);
        for band in 0..MEL_BANDS {
            let mean: f32 = feats.iter().map(|r| r[band]).sum::<f32>() / feats.len() as f32;
            assert!(mean.abs() < 1e-3, "band {band} mean {mean}");
        }
    }

    #[test]
    fn filters_cover_the_range() {
        let filters = mel_filters();
        assert_eq!(filters.len(), MEL_BANDS);
        for (band, weights) in filters.iter().enumerate() {
            assert!(weights.iter().any(|w| *w > 0.0), "band {band} is empty");
            assert!(weights.iter().all(|w| (0.0..=1.0).contains(w)));
        }
    }
}
