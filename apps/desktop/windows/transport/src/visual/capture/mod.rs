//! Broker only. An explicit source request starts a fresh capture worker.
//! Never pass picker objects, camera buffers or GPU handles over IPC.
mod camera;
mod gpu;
mod pixels;
mod screen;

use super::{Size, require};
use std::{
    sync::atomic::{AtomicBool, AtomicU8, Ordering},
    time::{Duration, Instant},
};
use windows::{
    Graphics::Capture::GraphicsCaptureSession,
    Win32::{
        Foundation::{CloseHandle, E_ABORT, E_ACCESSDENIED, E_FAIL, E_INVALIDARG, HWND},
        System::{Diagnostics::ToolHelp::*, WinRT::*},
        UI::WindowsAndMessaging::*,
    },
    core::{Interface, Result},
};

struct Apartment;

impl Apartment {
    fn start(mode: RO_INIT_TYPE) -> Result<Self> {
        unsafe { RoInitialize(mode)? };
        Ok(Self)
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { RoUninitialize() };
    }
}

pub fn camera_present() -> bool {
    camera::present()
}

pub fn camera_options() -> Option<String> {
    camera::options()
}

/// Sensor-free platform check. Never open a picker or enumerate cameras here.
pub fn supported() -> bool {
    let Ok(_apt) = Apartment::start(RO_INIT_MULTITHREADED) else {
        return false;
    };
    if !GraphicsCaptureSession::IsSupported().unwrap_or(false)
        || windows::core::factory::<
            windows::Graphics::Capture::GraphicsCapturePicker,
            IActivationFactory,
        >()
        .is_err()
    {
        return false;
    }
    // Check the hardware NV12 path without opening a source.
    let Ok(gpu) = gpu::Device::open() else {
        return false;
    };
    gpu::Converter::new(
        &gpu,
        Size {
            width: 1280,
            height: 720,
        },
    )
    .is_ok()
}

fn parent() -> Option<u32> {
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).ok()?;
        let mut entry = PROCESSENTRY32W {
            dwSize: size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut found = None;
        let mut result = Process32FirstW(snapshot, &mut entry);
        while result.is_ok() {
            if entry.th32ProcessID == std::process::id() {
                found = Some(entry.th32ParentProcessID);
                break;
            }
            result = Process32NextW(snapshot, &mut entry);
        }
        let _ = CloseHandle(snapshot);
        found
    }
}

fn owner_window(owner: u64, pid: u32) -> Option<HWND> {
    let raw = usize::try_from(owner).ok()?;
    let hwnd = HWND(raw as *mut _);
    let mut actual = 0;
    unsafe {
        raw != 0
            && pid != 0
            && IsWindow(Some(hwnd)).as_bool()
            && GetWindowThreadProcessId(hwnd, Some(&mut actual)) != 0
            && actual == pid
            && GetAncestor(hwnd, GA_ROOT) == hwnd
            && IsWindowVisible(hwnd).as_bool()
    }
    .then_some(hwnd)
}

// A minimized window retains WS_VISIBLE. Keep the audio session valid, but
// stop the picker and both capture sources even before Electron sends Off.
fn visible(owner: u64, pid: u32) -> bool {
    owner_window(owner, pid).is_some_and(|hwnd| unsafe { !IsIconic(hwnd).as_bool() })
}

/// Both values originate in Electron main. A renderer cannot nominate a
/// parent. Check the actual broker ancestry once, then the HWND on every tick.
pub fn valid_owner(owner: u64, parent_pid: u32) -> bool {
    owner_window(owner, parent_pid).is_some() && parent() == Some(parent_pid)
}

// One owner per device class. A pending picker never owns the webcam.
struct Reservation(&'static AtomicBool);
impl Reservation {
    fn acquire(device: Option<&str>) -> Option<Self> {
        static CAMERA: AtomicBool = AtomicBool::new(false);
        static SCREEN: AtomicBool = AtomicBool::new(false);
        let busy = if device.is_some() { &CAMERA } else { &SCREEN };
        busy.compare_exchange(false, true, Ordering::Acquire, Ordering::Relaxed)
            .ok()?;
        Some(Self(busy))
    }
}
impl Drop for Reservation {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

#[cfg(test)]
#[test]
fn cancelling_a_picker_does_not_release_or_block_camera() {
    let camera = Reservation::acquire(Some("one")).unwrap();
    let picker = Reservation::acquire(None).unwrap();
    assert!(Reservation::acquire(None).is_none());
    assert!(Reservation::acquire(Some("two")).is_none());
    drop(picker);
    let sharing = Reservation::acquire(None).unwrap();
    assert!(Reservation::acquire(Some("two")).is_none());
    drop(camera);
    let _switched = Reservation::acquire(Some("two")).unwrap();
    assert!(Reservation::acquire(None).is_none());
    drop(sharing);
}

type Sink<'a> = dyn FnMut(Size, &[u8], bool) -> bool + 'a;

#[derive(Default)]
pub struct Rates {
    pub native: AtomicU8,
    pub target: AtomicU8,
}
impl Rates {
    fn period(&self) -> Duration {
        Duration::from_micros(
            1_000_000
                / match self.target.load(Ordering::Relaxed) {
                    15 => 15,
                    60 => 60,
                    _ => 30,
                },
        )
    }
}

/// Run after Foundation::start on a dedicated broker MTA. The caller owns the
/// encoder. Bind current to this one call, generation, source and epoch and
/// recheck it before publishing encoded output. A false result is permanent.
pub fn run(
    device: Option<&str>,
    owner: u64,
    parent_pid: u32,
    rates: &Rates,
    current: impl Fn() -> bool,
    repair: impl Fn() -> bool,
    mut frame: impl FnMut(Size, &[u8], u64, bool) -> bool,
) -> Result<()> {
    if !std::env::args_os()
        .nth(1)
        .is_some_and(|arg| arg == "--voice")
        || !current()
        || !valid_owner(owner, parent_pid)
    {
        return Err(E_ACCESSDENIED.into());
    }
    let _reservation = Reservation::acquire(device).ok_or(E_ACCESSDENIED)?;
    let _apt = Apartment::start(RO_INIT_MULTITHREADED)?;
    let live = || current() && visible(owner, parent_pid);
    let start = Instant::now();
    let mut last = 0;
    let mut deliver = |size: Size, nv12: &[u8], repeat: bool| {
        if !live() || !size.valid() || nv12.len() != size.nv12() {
            return false;
        }
        last = (start.elapsed().as_micros() as u64).max(last + 1);
        frame(size, nv12, last, repeat)
    };
    if let Some(id) = device {
        camera::run(id, rates, &live, &mut deliver)
    } else {
        screen::run(owner, parent_pid, rates, &live, &repair, &mut deliver)
    }
}
