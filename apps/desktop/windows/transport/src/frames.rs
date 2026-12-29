//! WASAPI submits variable packet lengths. Keep at most one partial frame
//! between callbacks and never let a captured fragment survive mute.
pub const N: usize = 960;
pub type Frame = [i16; N];

pub struct Frames {
    data: Frame,
    offset: usize,
}

impl Frames {
    pub fn new() -> Self {
        Self {
            data: [0; N],
            offset: 0,
        }
    }

    pub fn discard(&mut self) {
        self.offset = 0;
        self.data.fill(0);
    }

    pub fn capture(&mut self, mut input: &[i16], mut send: impl FnMut(&Frame) -> bool) {
        while !input.is_empty() {
            let count = input.len().min(N - self.offset);
            self.data[self.offset..self.offset + count].copy_from_slice(&input[..count]);
            input = &input[count..];
            self.offset += count;
            if self.offset == N {
                self.offset = 0;
                if !send(&self.data) {
                    // Capture is best effort. Contention and route recovery
                    // both decline frames. Drop the tail too, never replay it.
                    self.discard();
                    return;
                }
            }
        }
    }

    pub fn render(&mut self, mut output: &mut [i16], mut receive: impl FnMut() -> Option<Frame>) {
        while !output.is_empty() {
            if self.offset == 0 {
                let Some(frame) = receive() else {
                    output.fill(0);
                    return;
                };
                self.data = frame;
            }
            let count = output.len().min(N - self.offset);
            output[..count].copy_from_slice(&self.data[self.offset..self.offset + count]);
            output = &mut output[count..];
            self.offset = (self.offset + count) % N;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_partial_speech_crosses_a_mute_boundary() {
        let mut queue = Frames::new();
        queue.capture(&[9; 600], |_| panic!());
        queue.discard();
        let mut sent = Vec::new();
        for count in [117, 1003, 800] {
            queue.capture(&vec![3; count], |f| {
                sent.push(*f);
                true
            });
        }
        assert_eq!(sent, [[3; N]; 2]);
    }

    #[test]
    fn a_declined_frame_does_not_end_capture_or_leak_into_recovery() {
        let mut queue = Frames::new();
        queue.capture(&[1; N - 10], |_| panic!());
        queue.capture(&[1; 480], |_| false);
        let mut sent = Vec::new();
        queue.capture(&[2; N], |f| {
            sent.push(*f);
            true
        });
        assert_eq!(sent, [[2; N]]);
    }

    #[test]
    fn render_handles_split_frames_and_fills_only_missing_samples_with_silence() {
        let mut queue = Frames::new();
        let mut frames = [[3; N], [4; N]].into_iter();
        let mut output = [99; N * 2 + 120];
        for part in output.chunks_mut(719) {
            queue.render(part, || frames.next());
        }
        assert_eq!(output[..N], [3; N]);
        assert_eq!(output[N..2 * N], [4; N]);
        assert_eq!(output[2 * N..], [0; 120]);
    }
}
