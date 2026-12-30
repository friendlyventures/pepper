//! Synthetic broker host for the actual worker, including the token checks,
//! job limits and ACK pipe. Keep pumping while the child creates its HWND.
use super::{Header, worker};
use std::time::{Duration, Instant};
use windows::{Win32::UI::WindowsAndMessaging::*, core::w};

pub fn self_test() -> Result<(), &'static str> {
    let (child, mut pipe, event) = worker::Worker::connect().map_err(|_| "restricted launch")?;
    let owner = unsafe {
        CreateWindowExW(
            WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
            w!("STATIC"),
            None,
            WS_POPUP,
            -30000,
            -30000,
            320,
            240,
            None,
            None,
            None,
            None,
        )
    }
    .map_err(|_| "offscreen host")?;
    unsafe {
        let _ = ShowWindow(owner, SW_SHOWNOACTIVATE);
    }
    let sent = Header::Check {
        hwnd: owner.0 as u64,
        pid: std::process::id(),
    }
    .send(&mut pipe, &[])
    .is_ok();
    drop(pipe);
    let deadline = Instant::now() + Duration::from_secs(4);
    let mut painted = false;
    while sent && Instant::now() < deadline {
        unsafe {
            let mut msg = MSG::default();
            for _ in 0..32 {
                if !PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                    break;
                }
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
        if worker::acknowledged(&event, 5) {
            painted = true;
            break;
        }
        if !child.running() {
            painted = worker::acknowledged(&event, 0);
            break;
        }
    }
    let closed = child.finish();
    unsafe {
        let _ = DestroyWindow(owner);
    }
    closed.map_err(|_| "worker or profile cleanup")?;
    if !painted {
        return Err("isolated decode, paint, resize and hide");
    }
    Ok(())
}
