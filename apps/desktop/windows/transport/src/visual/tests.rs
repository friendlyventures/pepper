use super::*;

// Synthetic luma checkerboard with a moving stripe. No camera or display.
fn pattern(size: Size, index: u64) -> Vec<u8> {
    let mut pixels = vec![128; size.nv12()];
    let w = size.width as usize;
    for (i, pixel) in pixels[..w * size.height as usize].iter_mut().enumerate() {
        let (x, y) = (i % w, i / w);
        *pixel = if x / 8 == index as usize {
            128
        } else if (x / 32 + y / 32) % 2 == 0 {
            32
        } else {
            224
        };
    }
    pixels
}

fn verify(frames: &[Frame], size: Size, first: u64) {
    assert_eq!(frames.len() as u64, 12 - first);
    for (n, frame) in frames.iter().enumerate() {
        let i = n as u64 + first;
        assert_eq!(frame.timestamp_us, i * 33_333);
        assert_eq!(frame.nv12.len(), size.nv12());
        let error: usize = frame
            .nv12
            .iter()
            .zip(pattern(size, i))
            .map(|(actual, expected)| actual.abs_diff(expected) as usize)
            .sum();
        assert!(error < frame.nv12.len() * 8, "wrong decoded pixels at {i}");
    }
}

#[test]
fn decodes_external_baseline_with_cropped_luma_and_interleaved_chroma() -> Result<()> {
    let runtime = Foundation::start()?;
    for (packet, width, height) in [(annex_b::RED, 160, 90), (annex_b::APPLE_RED, 192, 108)] {
        let size = Size { width, height };
        let mut decoder = Decoder::new(&runtime, size)?;
        let mut frames = decoder.push(&Picture {
            timestamp_us: 0,
            keyframe: true,
            annex_b: packet.to_vec(),
        })?;
        frames.extend(decoder.finish()?);
        assert_eq!(frames.len(), 1);
        let pixels = &frames[0].nv12;
        assert_eq!(pixels.len(), size.nv12());
        let (y, uv) = pixels.split_at((width * height) as usize);
        assert!(y.iter().all(|v| v.abs_diff(81) < 4));
        assert!(
            uv.as_chunks::<2>()
                .0
                .iter()
                .all(|pair| pair[0].abs_diff(90) < 4 && pair[1].abs_diff(240) < 4)
        );
    }
    Ok(())
}

// Reproduce one capture event, then only idle keyframe requests. Neither
// transform may depend on end-of-stream to show the initial or restored image.
#[test]
fn static_screen_restores_without_capture_events_or_drain() -> Result<()> {
    let runtime = Foundation::start()?;
    let size = Size {
        width: 320,
        height: 240,
    };
    let pixels = pattern(size, 0);
    let mut encoder = Encoder::new(&runtime, size, 1_000_000)?;
    let mut timestamp = 0;
    for _ in 0..2 {
        let mut decoder = Decoder::new(&runtime, size)?;
        let mut decoded = None;
        for _ in 0..6 {
            for picture in encoder.push(&pixels, timestamp, true)? {
                if picture.keyframe {
                    decoded = decoder.push(&picture)?.pop();
                    if decoded.is_some() {
                        break;
                    }
                }
            }
            timestamp += 1_000_000;
            if decoded.is_some() {
                break;
            }
        }
        let frame = decoded.expect("stationary screen never displayed");
        assert_eq!(frame.nv12.len(), pixels.len());
        let error: usize = frame
            .nv12
            .iter()
            .zip(&pixels)
            .map(|(a, b)| a.abs_diff(*b) as usize)
            .sum();
        assert!(error < pixels.len() * 8);
    }
    Ok(())
}

// Synthetic only. A live rate switch does not drain the old transform or
// reset the capture clock. The receiving lane only replaces its decoder
// when the dimensions change, including on a return to the original size.
#[test]
fn adaptive_switches_restart_prediction_and_keep_changing_pixels() -> Result<()> {
    let runtime = Foundation::start()?;
    let mut lane = None;
    let mut timestamp = 0;
    let mut last = None;
    for (width, height, fps, rate) in [
        (1280, 720, 30, 1_800_000),
        (1920, 1080, 30, 3_600_000),
        (1920, 1080, 60, 6_000_000),
        (640, 360, 15, 500_000),
        (1280, 720, 60, 3_200_000),
        (1920, 1080, 60, 9_000_000),
        (1280, 720, 15, 1_500_000),
    ] {
        let size = Size { width, height };
        eprintln!("Live MF {width}x{height} {fps} fps {rate} bps");
        let mut encoder = Encoder::at_rate(&runtime, size, rate, fps)?;
        if !matches!(lane,Some((old,_)) if old==size) {
            lane = Some((size, Decoder::new(&runtime, size)?));
        }
        let mut pixels = vec![128; size.nv12()];
        let mut first = true;
        let mut luma = Vec::new();
        let start = timestamp;
        for i in 0..12 {
            pixels[..(width * height) as usize].fill(26 + 16 * i);
            for picture in encoder.push(&pixels, timestamp, first)? {
                assert!(!first || picture.keyframe);
                assert!(last.is_none_or(|t| t < picture.timestamp_us));
                last = Some(picture.timestamp_us);
                first = false;
                for frame in lane.as_mut().unwrap().1.push(&picture)? {
                    if frame.timestamp_us >= start {
                        assert_eq!(frame.nv12.len(), size.nv12());
                        luma.push(frame.nv12[0]);
                    }
                }
            }
            timestamp += 1_000_000 / u64::from(fps);
        }
        luma.dedup();
        assert!(luma.len() >= 4, "no live motion after switch: {luma:?}");
    }
    Ok(())
}

#[test]
fn synthetic_round_trip_and_recovery() -> Result<()> {
    let runtime = Foundation::start()?;
    for size in [
        Size {
            width: 320,
            height: 240,
        },
        Size {
            width: 180,
            height: 320,
        },
    ] {
        eprintln!("MF encode {size:?}");
        let mut encoder = Encoder::new(&runtime, size, 1_000_000)?;
        let mut packets = Vec::new();
        for i in 0..12 {
            packets.extend(encoder.push(&pattern(size, i), i * 33_333, i == 6)?);
        }
        assert!(!packets.is_empty(), "encoder buffered the entire stream");
        packets.extend(encoder.finish()?);
        assert_eq!(packets.len(), 12);
        assert!(packets[0].keyframe && packets[6].keyframe);
        let delta = packets
            .iter()
            .find(|p| !p.keyframe)
            .expect("inter-frame encoding");

        eprintln!("MF decode {size:?}");
        let mut decoder = Decoder::new(&runtime, size)?;
        assert!(decoder.push(delta).is_err());
        let mut frames = Vec::new();
        for p in &packets {
            frames.extend(decoder.push(p)?);
        }
        assert!(!frames.is_empty(), "decoder buffered the entire stream");
        frames.extend(decoder.finish()?);
        verify(&frames, size, 0);

        eprintln!("MF recovery {size:?}");
        let mut decoder = Decoder::new(&runtime, size)?;
        decoder.push(&packets[0])?;
        decoder.reset()?;
        assert!(decoder.push(delta).is_err());
        let mut recovered = Vec::new();
        for p in &packets[6..] {
            recovered.extend(decoder.push(p)?);
        }
        recovered.extend(decoder.finish()?);
        verify(&recovered, size, 6);
    }
    Ok(())
}
