//! Debug-only, standalone, sensor-free proof. No renderer or live call path.
//! Two slots belong to a single synthetic epoch. Keys are the entire protocol:
//! 0 producer, 1 consumer, 2 simulate a producer finishing after revocation.
mod surface;
mod worker;

use super::{Decoder, Foundation, Picture, Size, annex_b};
use surface::{Target, Warp};
use windows::Win32::{
    Foundation::{GetHandleInformation, HANDLE},
    System::Threading::GetCurrentProcess,
};

type Check<T> = Result<T, Box<dyn std::error::Error>>;
const WIDTH: u32 = 160;
const HEIGHT: u32 = 90;

pub fn run(child: bool) {
    if child {
        if let Err(stage) = produce() {
            std::process::exit(stage);
        }
    } else if let Err(err) = prove() {
        eprintln!("Visual proof failed: {err}");
        std::process::exit(1);
    }
}

fn prove() -> Check<()> {
    if std::env::args_os().len() != 2 {
        return Err("No arguments expected".into());
    }
    let mut profile = worker::Profile::create()?;
    let result = present();
    profile.remove()?;
    eprintln!("Removed test AppContainer profile");
    result?;
    println!("PASS AppContainer, WARP, decoded red, revoke, stale frame ignored");
    Ok(())
}

fn present() -> Check<()> {
    let gpu = Warp::new()?;
    let epoch = 1;
    let mut target = Target::new(&gpu, epoch)?;
    target.expect_red(false)?;
    // A blank throwaway slot distinguishes WARP import support from child
    // inheritance. Drop it before launch. Only the restricted worker decodes.
    let control = (|| -> Check<()> {
        let (_blank, handle) = gpu.control_slot()?;
        let other = Warp::new()?;
        other
            .open(handle.0)
            .map_err(|code| worker::exit_reason(code as u32))?;
        Ok(())
    })();
    match control {
        Ok(()) => eprintln!("Second WARP device opened blank WRITE-only slot"),
        Err(error) => eprintln!("Second WARP device import: {error}"),
    }
    let (first, a) = gpu.worker_slot()?;
    let (late, b) = gpu.worker_slot()?;
    if first.acquire(1, 0)? || !late.acquire(0, 0)? {
        return Err("Incorrect initial mutex state".into());
    }
    eprintln!("Offscreen target black, awaiting restricted worker on two READ | WRITE slots");
    let worker = worker::Worker::launch([a.0, b.0])?;
    let result = (|| -> Check<()> {
        if !target.present(&first, epoch)? {
            return Err("Valid frame rejected".into());
        }
        target.expect_red(true)?;
        target.revoke()?;
        target.expect_red(false)?;
        late.release(2)?;
        if target.present(&late, epoch)? {
            return Err("Late frame accepted".into());
        }
        target.expect_red(false)
    })();
    worker.finish()?;
    drop((a, b));
    result
}

// Exit stages stay visible even though no console or control pipe is inherited.
fn produce() -> Result<(), i32> {
    worker::verify(unsafe { GetCurrentProcess() }).map_err(|_| 10)?;
    let mut args = std::env::args_os().skip(2);
    let mut handle = || {
        args.next()?
            .to_str()?
            .parse::<usize>()
            .ok()
            .map(|h| HANDLE(h as _))
    };
    let (first, late) = (handle().ok_or(11)?, handle().ok_or(11)?);
    if first == late || first.is_invalid() || late.is_invalid() || args.next().is_some() {
        return Err(11);
    }
    // Check inherited handles before D3D initialization can reuse a missing slot.
    unsafe {
        GetHandleInformation(first, &mut 0).map_err(|_| 13)?;
        GetHandleInformation(late, &mut 0).map_err(|_| 14)?;
    }
    let gpu = Warp::new().map_err(|_| 12)?;
    let first = gpu.open(first)?;
    let late = gpu.open(late)?;
    let pixels = synthetic_frame().map_err(|_| 15)?;
    first.publish(&gpu, 0, &pixels).map_err(|_| 16)?;
    late.publish(&gpu, 2, &pixels).map_err(|_| 17)
}

// CPU conversion is intentionally confined to this small deterministic test.
fn synthetic_frame() -> Check<Vec<u8>> {
    let runtime = Foundation::start()?;
    let mut decoder = Decoder::new(
        &runtime,
        Size {
            width: WIDTH,
            height: HEIGHT,
        },
    )?;
    let mut decoded = decoder.push(&Picture {
        timestamp_us: 0,
        keyframe: true,
        annex_b: annex_b::RED.to_vec(),
    })?;
    decoded.extend(decoder.finish()?);
    if decoded.len() != 1 {
        return Err("Expected one decoded frame".into());
    }
    let (luma, chroma) = decoded[0].nv12.split_at((WIDTH * HEIGHT) as usize);
    let mut bgra = Vec::with_capacity(luma.len() * 4);
    let width = WIDTH as usize;
    let clip = |v: i32| ((v + 128) >> 8).clamp(0, 255) as u8;
    for (i, &value) in luma.iter().enumerate() {
        let pair = (i / width / 2) * width + ((i % width) & !1);
        let y = 298 * (value as i32 - 16);
        let u = chroma[pair] as i32 - 128;
        let v = chroma[pair + 1] as i32 - 128;
        bgra.extend([
            clip(y + 516 * u),
            clip(y - 100 * u - 208 * v),
            clip(y + 409 * v),
            255,
        ]);
    }
    Ok(bgra)
}
