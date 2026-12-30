//! The broker determines every byte count before reading a reply. The worker
//! returns a single tag and, only for tag 1, exactly one tightly packed NV12
//! frame. No child-supplied dimensions, pointers, stride or allocations.
use super::super::{Decoder, Foundation, Picture, Size, annex_b};
use super::{
    Check,
    wire::{Header, Track},
};
use std::{
    fs::File,
    io::{Read, Write},
};

pub(super) const PROOF: Size = Size {
    width: 160,
    height: 90,
};

fn extent(size: Size) -> Check<usize> {
    if !size.valid() {
        return Err("Invalid pixel geometry".into());
    }
    Ok(size.nv12())
}

fn read(input: &mut impl Read, size: Size) -> Check<Option<Vec<u8>>> {
    let n = extent(size)?;
    let mut flag = [0];
    input.read_exact(&mut flag)?;
    match flag[0] {
        0 => Ok(None),
        1 => {
            let mut frame = vec![0; n];
            input.read_exact(&mut frame)?;
            Ok(Some(frame))
        }
        _ => Err("Unexpected decoder reply".into()),
    }
}

pub(super) struct Link {
    commands: File,
    replies: File,
}
impl Link {
    pub fn new(commands: File, replies: File) -> Self {
        Self { commands, replies }
    }
    pub fn check(&mut self) -> Check<Vec<u8>> {
        // Exercise the same streaming decoder as a stationary screen after
        // restore. A transform may buffer the first IDR; never drain it here.
        let mut result = None;
        for i in 0..6 {
            let header = Header::Picture {
                local: false,
                track: Track {
                    generation: 1,
                    epoch: 1,
                    screen: true,
                },
                width: PROOF.width as u16,
                height: PROOF.height as u16,
                idr: true,
                timestamp: i * 1_000_000,
                len: annex_b::RED.len(),
            };
            result = self.decode(header, annex_b::RED)?;
            if result.is_some() {
                break;
            }
        }
        let frame = result.ok_or("Missing decoded image")?;
        // Discard the test stream before accepting any real picture. The
        // second check also starts at PTS zero to prove the reset worked.
        self.reset()?;
        let (y, uv) = frame.split_at((PROOF.width * PROOF.height) as usize);
        if !y.iter().all(|v| v.abs_diff(81) < 4)
            || !uv
                .as_chunks::<2>()
                .0
                .iter()
                .all(|v| v[0].abs_diff(90) < 4 && v[1].abs_diff(240) < 4)
        {
            return Err("Unexpected test pixels".into());
        }
        Ok(frame)
    }
    pub fn reset(&mut self) -> Check<()> {
        Header::Reset.send(&mut self.commands, &[])
    }
    pub fn decode(&mut self, header: Header, data: &[u8]) -> Check<Option<Vec<u8>>> {
        let Header::Picture { width, height, .. } = header else {
            return Err("Missing picture".into());
        };
        let size = Size {
            width: width.into(),
            height: height.into(),
        };
        extent(size)?;
        header.send(&mut self.commands, data)?;
        read(&mut self.replies, size)
    }
}

struct Stream<'a> {
    track: Track,
    size: Size,
    decoder: Decoder<'a>,
}

// This is the only decoder entry point and is reached after both token checks.
pub(super) fn serve(mut input: File, mut output: File, stage: &mut i32) -> Check<()> {
    *stage = 10;
    let rt = Foundation::start()?;
    let mut streams: [Option<Stream>; 2] = [None, None];
    loop {
        let (header, data) = Header::read(&mut input)?;
        let (size, frame) = match header {
            Header::Reset => {
                streams = [None, None];
                continue;
            }
            Header::Picture {
                track,
                local,
                width,
                height,
                idr,
                timestamp,
                ..
            } => {
                let size = Size {
                    width: width.into(),
                    height: height.into(),
                };
                extent(size)?;
                let lane = &mut streams[usize::from(local)];
                if lane
                    .as_ref()
                    .is_none_or(|s| s.track != track || s.size != size)
                {
                    if !idr {
                        output.write_all(&[0])?;
                        continue;
                    }
                    *stage = 12;
                    *lane = Some(Stream {
                        track,
                        size,
                        decoder: Decoder::new(&rt, size)?,
                    });
                }
                *stage = 13;
                let decoder = &mut lane.as_mut().ok_or("Decoder missing")?.decoder;
                (
                    size,
                    decoder
                        .push(&Picture {
                            timestamp_us: timestamp,
                            keyframe: idr,
                            annex_b: data,
                        })?
                        .pop(),
                )
            }
            _ => return Err("Unexpected decoder request".into()),
        };
        if let Some(frame) = frame {
            if frame.nv12.len() != extent(size)? {
                return Err("Invalid frame extent".into());
            }
            output.write_all(&[1])?;
            output.write_all(&frame.nv12)?;
        } else {
            output.write_all(&[0])?;
        }
    }
}

#[cfg(test)]
#[test]
fn decoder_pipe_rejects_bad_geometry_bad_tags_and_short_replies() {
    for size in [
        Size {
            width: 0,
            height: 16,
        },
        Size {
            width: 159,
            height: 90,
        },
        Size {
            width: u32::MAX,
            height: u32::MAX,
        },
    ] {
        assert!(read(&mut &[0][..], size).is_err());
    }
    assert!(read(&mut &[2][..], PROOF).is_err());
    assert!(read(&mut &[1, 0][..], PROOF).is_err());
    assert!(read(&mut &[0][..], PROOF).unwrap().is_none());
    let mut frame = vec![1; PROOF.nv12() + 2];
    *frame.last_mut().unwrap() = 0;
    let mut input = frame.as_slice();
    assert_eq!(
        read(&mut input, PROOF).unwrap().unwrap().len(),
        PROOF.nv12()
    );
    assert_eq!(input, [0]);
}
