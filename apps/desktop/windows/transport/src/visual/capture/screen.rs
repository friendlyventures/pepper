//! Only a fresh GraphicsCapturePicker selection is allowed. No remembered
//! item, window enumeration, CreateForWindow or whole-desktop fallback.
use super::*;
use gpu::{Converter, Device};
use std::{
    sync::{
        Arc,
        mpsc::{self, RecvTimeoutError},
    },
    thread,
};
use windows::{
    Foundation::TypedEventHandler,
    Graphics::{Capture::*, DirectX::DirectXPixelFormat, SizeInt32},
    Win32::UI::Shell::IInitializeWithWindow,
    core::IInspectable,
};

const FORMAT: DirectXPixelFormat = DirectXPixelFormat::B8G8R8A8UIntNormalized;

fn picker(owner: u64, pid: u32, stop: &AtomicBool) -> Result<GraphicsCaptureItem> {
    let _apt = Apartment::start(RO_INIT_SINGLETHREADED)?;
    let picker = GraphicsCapturePicker::new()?;
    let init: IInitializeWithWindow = picker.cast()?;
    let active = || !stop.load(Ordering::Acquire) && visible(owner, pid);
    if !active() {
        return Err(E_ABORT.into());
    }
    unsafe {
        init.Initialize(HWND(owner as usize as *mut _))?;
    }
    if !active() {
        return Err(E_ABORT.into());
    }
    let choice = picker.PickSingleItemAsync()?;
    loop {
        if !active() {
            let _ = choice.Cancel();
            return Err(E_ABORT.into());
        }
        // AsyncStatus::Started == 0. Cancellation or an empty selection
        // also fails GetResults. No other source may be silently selected.
        if choice.Status()?.0 != 0 {
            return choice.GetResults();
        }
        unsafe {
            let mut msg = MSG::default();
            for _ in 0..32 {
                if !PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                    break;
                }
                if msg.message == WM_QUIT {
                    let _ = choice.Cancel();
                    return Err(E_ABORT.into());
                }
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
        thread::sleep(Duration::from_millis(10));
    }
}

fn select(owner: u64, pid: u32, live: &dyn Fn() -> bool) -> Result<GraphicsCaptureItem> {
    let stop = AtomicBool::new(false);
    thread::scope(|scope| {
        let task = thread::Builder::new()
            .name("Pepper picker".into())
            .spawn_scoped(scope, || picker(owner, pid, &stop))
            .map_err(|_| E_FAIL)?;
        let started = Instant::now();
        while !task.is_finished() {
            if !live() || started.elapsed() > Duration::from_secs(30) {
                stop.store(true, Ordering::Release);
                return Err(E_ABORT.into());
            }
            thread::sleep(Duration::from_millis(12));
        }
        task.join().map_err(|_| E_FAIL)?
    })
}

struct Cleanup<F: Fn()>(F);
impl<F: Fn()> Drop for Cleanup<F> {
    fn drop(&mut self) {
        (self.0)();
    }
}

fn dimensions(size: SizeInt32) -> Result<Size> {
    require(size.Width > 0 && size.Height > 0)?;
    let input = Size {
        width: size.Width as u32,
        height: size.Height as u32,
    };
    require(pixels::screen_size(input.width, input.height).is_some())?;
    Ok(input)
}

pub(super) fn run(
    owner: u64,
    pid: u32,
    rates: &Rates,
    live: &dyn Fn() -> bool,
    repair: &dyn Fn() -> bool,
    deliver: &mut Sink<'_>,
) -> Result<()> {
    if !live() || !GraphicsCaptureSession::IsSupported()? {
        return Err(E_ABORT.into());
    }
    let item = select(owner, pid, live)?;
    if !live() {
        return Err(E_ABORT.into());
    }
    let closed = Arc::new(AtomicBool::new(false));
    let flag = closed.clone();
    let token = item.Closed(
        &TypedEventHandler::<GraphicsCaptureItem, IInspectable>::new(move |_, _| {
            flag.store(true, Ordering::Release);
            Ok(())
        }),
    )?;
    let _closed = Cleanup(|| {
        let _ = item.RemoveClosed(token);
    });
    let active = || live() && !closed.load(Ordering::Acquire);
    let device = Device::open()?;
    let mut size = item.Size()?;
    let mut converter = Converter::new(&device, dimensions(size)?)?;
    let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(&device.winrt, FORMAT, 2, size)?;
    let _pool = Cleanup(|| {
        let _ = pool.Close();
    });
    let (tx, rx) = mpsc::sync_channel(1);
    let arrived = pool.FrameArrived(&TypedEventHandler::<
        Direct3D11CaptureFramePool,
        IInspectable,
    >::new(move |_, _| {
        let _ = tx.try_send(());
        Ok(())
    }))?;
    let _events = Cleanup(|| {
        let _ = pool.RemoveFrameArrived(arrived);
    });
    let session = pool.CreateCaptureSession(&item)?;
    let _session = Cleanup(|| {
        let _ = session.Close();
    });
    if !active() {
        return Err(E_ABORT.into());
    }
    session.StartCapture()?;
    let mut next = Instant::now();
    let mut waiting = Some(next);
    let mut last = next;
    while active() {
        if waiting.is_some_and(|at| at.elapsed() > Duration::from_secs(5)) {
            return Err(E_FAIL.into());
        }
        match rx.recv_timeout(Duration::from_millis(30)) {
            Ok(()) => {}
            Err(RecvTimeoutError::Timeout) => {
                device.check()?;
                // A stationary window may never issue another FrameArrived.
                if !idle_repair(
                    &mut last,
                    Instant::now(),
                    converter.size,
                    converter.latest(),
                    || active() && repair(),
                    deliver,
                ) {
                    break;
                }
                continue;
            }
            Err(_) => return Err(E_FAIL.into()),
        }
        if !active() {
            break;
        }
        // Wait BEFORE draining so the final frame of a short scroll is
        // retained even if the sender settles inside the current interval.
        thread::sleep(next.saturating_duration_since(Instant::now()));
        if !active() {
            break;
        }
        // Coalesce notifications. At most two pool frames are outstanding.
        let mut latest = None;
        for _ in 0..2 {
            match pool.TryGetNextFrame() {
                Ok(frame) => {
                    if let Some(old) = latest.replace(frame) {
                        old.Close()?;
                    }
                }
                // windows-core maps a successful call with a null
                // COM result (empty pool) to Error::empty(), HRESULT 0.
                Err(e) if e.code().is_ok() => break,
                Err(e) => return Err(e),
            }
        }
        let Some(frame) = latest else {
            continue;
        };
        let release = Cleanup(|| {
            let _ = frame.Close();
        });
        let updated = frame.ContentSize()?;
        if updated != size {
            // Pixels beyond ContentSize are undefined during resize. Retire
            // all old frame references before replacing the pool and views.
            drop(release);
            drop(frame);
            if !active() {
                break;
            }
            let input = dimensions(updated)?;
            pool.Recreate(&device.winrt, FORMAT, 2, updated)?;
            converter = Converter::new(&device, input)?;
            size = updated;
            waiting.get_or_insert_with(Instant::now);
            continue;
        }
        let now = Instant::now();
        // Account for scheduler oversleep but don't build up burst credit.
        let period = rates.period();
        next = if now.saturating_duration_since(next) > period {
            now + period
        } else {
            (next + period).max(now + period * 5 / 6)
        };
        let out = converter.size;
        let data = converter.read(&frame.Surface()?)?;
        drop(release);
        drop(frame);
        if !active() || !deliver(out, data, false) {
            break;
        }
        last = now;
        waiting = None;
    }
    if closed.load(Ordering::Acquire) {
        return Err(E_ABORT.into());
    }
    Ok(())
}

// Use the normal live checks, timestamp and encoder path. A new converter
// starts empty so pixels cannot cross a resize, picker or session boundary.
fn idle_repair(
    last: &mut Instant,
    now: Instant,
    size: Size,
    pixels: &[u8],
    requested: impl FnOnce() -> bool,
    deliver: &mut Sink<'_>,
) -> bool {
    if pixels.is_empty() || now.duration_since(*last) < Duration::from_millis(150) || !requested() {
        return true;
    }
    *last = now;
    deliver(size, pixels, true)
}

#[test]
fn repair_static_window_without_another_frame_arrival() {
    let mut last = Instant::now();
    let now = last + Duration::from_secs(1);
    let size = Size {
        width: 16,
        height: 16,
    };
    let pixels = vec![17; size.nv12()];
    let mut received = Vec::new();
    let mut deliver = |s, data: &[u8], repeat: bool| {
        assert!(repeat);
        assert_eq!(s, size);
        received.push(data[0]);
        true
    };
    assert!(idle_repair(
        &mut last,
        now,
        size,
        &pixels,
        || false,
        &mut deliver
    ));
    assert!(idle_repair(
        &mut last,
        now,
        size,
        &pixels,
        || true,
        &mut deliver
    ));
    assert!(idle_repair(
        &mut last,
        now,
        size,
        &pixels,
        || true,
        &mut deliver
    ));
    let later = now + Duration::from_millis(200);
    assert!(idle_repair(
        &mut last,
        later,
        size,
        &[],
        || true,
        &mut deliver
    ));
    assert_eq!(received, [17]);
    assert!(!idle_repair(
        &mut last,
        later,
        size,
        &pixels,
        || true,
        &mut |_, _, _| false
    ));
}
