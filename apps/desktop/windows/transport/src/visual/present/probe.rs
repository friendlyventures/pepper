//! Exercise the real decoder worker, bounded reply and trusted offscreen HWND.
//! No renderer, camera or user screen participates.
use super::{display, worker};
use std::{sync::mpsc::sync_channel, thread, time::Duration};
use windows::{Win32::UI::WindowsAndMessaging::*, core::w};

pub fn self_test() -> super::Check<()> {
    let (child, mut link) = worker::Worker::connect()?;
    let (tx, rx) = sync_channel(1);
    thread::Builder::new()
        .name("visual-proof".into())
        .spawn(move || {
            if let Ok(first) = link.check()
                && link.reset().is_ok()
                && let Ok(restored) = link.check()
            {
                let _ = tx.send((first, restored));
            }
        })?;
    let result = rx.recv_timeout(Duration::from_secs(4));
    let exit = child.exit_code();
    child.finish().map_err(|_| "decoder or profile cleanup")?;
    let (first, restored) = result.map_err(|_| match exit {
        Some(1) => "token or pipe",
        Some(10) => "Media Foundation",
        Some(12) => "decoder initialization",
        Some(13) => "static decode or reply",
        Some(259) => "decoder timeout or malformed pixels",
        _ => "worker failed",
    })?;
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
    let mut stage = 0;
    let paint = display::check(
        owner.0 as u64,
        std::process::id(),
        &first,
        &restored,
        &mut stage,
    );
    unsafe {
        let _ = DestroyWindow(owner);
    }
    paint.map_err(|e| format!("trusted display {stage} ({e})").into())
}
