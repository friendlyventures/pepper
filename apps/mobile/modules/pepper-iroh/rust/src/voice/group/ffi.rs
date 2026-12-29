use super::*;

// Every borrowed string is used only synchronously inside its FFI call.
unsafe fn string<'a>(s: *const c_char) -> Option<&'a str> {
    if s.is_null() {
        return None;
    }
    unsafe { CStr::from_ptr(s) }.to_str().ok()
}

#[unsafe(no_mangle)]
pub extern "C" fn pepper_group_create() -> u64 {
    catch_unwind(create).ok().flatten().unwrap_or(0)
}

/// # Safety
/// Pass a valid nul-terminated edge UUID. Release any non-null return
/// with pepper_iroh_free. Control worker only.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pepper_group_offer(
    handle: u64,
    slot: u8,
    id: *const c_char,
    caller: bool,
) -> *mut c_char {
    catch_unwind(|| {
        let edge = unsafe { string(id) }?;
        Some(
            CString::new(offer(handle, slot, edge, caller)?)
                .ok()?
                .into_raw(),
        )
    })
    .ok()
    .flatten()
    .unwrap_or(ptr::null_mut())
}

/// # Safety
/// Pass nul-terminated edge UUID and accepted remote offer. Control worker only.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pepper_group_connect(
    handle: u64,
    slot: u8,
    id: *const c_char,
    remote: *const c_char,
) -> bool {
    catch_unwind(|| {
        let (Some(edge), Some(peer)) = (unsafe { string(id) }, unsafe { string(remote) }) else {
            return false;
        };
        connect(handle, slot, edge, peer)
    })
    .unwrap_or(false)
}

/// # Safety
/// Pass the exact authorized roster in slot order. Each pointer must be a
/// nul-terminated UUID, or null for an unoccupied slot.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pepper_group_admit(
    handle: u64,
    first: *const c_char,
    second: *const c_char,
) -> bool {
    catch_unwind(|| {
        let a = unsafe { string(first) };
        let b = unsafe { string(second) };
        if a.is_none() != first.is_null() || b.is_none() != second.is_null() {
            return false;
        }
        admit(handle, a, b)
    })
    .unwrap_or(false)
}

/// # Safety
/// Pass a valid nul-terminated edge UUID.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pepper_group_alive(handle: u64, slot: u8, id: *const c_char) -> bool {
    catch_unwind(|| unsafe { string(id) }.is_some_and(|s| alive(handle, slot, s))).unwrap_or(false)
}

/// # Safety
/// Pass a valid nul-terminated edge UUID.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pepper_group_revoke(handle: u64, slot: u8, id: *const c_char) -> bool {
    catch_unwind(|| unsafe { string(id) }.is_some_and(|s| revoke(handle, slot, s))).unwrap_or(false)
}

#[unsafe(no_mangle)]
pub extern "C" fn pepper_group_mute(handle: u64, muted: bool) -> bool {
    catch_unwind(|| mute(handle, muted)).unwrap_or(false)
}

/// # Safety
/// Supply 960 readable, aligned local microphone samples at 48 kHz.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pepper_group_capture(
    handle: u64,
    samples: *const i16,
    count: usize,
) -> bool {
    catch_unwind(|| {
        !samples.is_null()
            && count == SAMPLES
            && capture(handle, unsafe { &*samples.cast::<Frame>() })
    })
    .unwrap_or(false)
}

/// # Safety
/// Supply 960 writable, aligned samples. On false nothing is written and
/// the output device must supply silence.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pepper_group_playout(
    handle: u64,
    samples: *mut i16,
    count: usize,
) -> bool {
    catch_unwind(|| {
        if samples.is_null() || count != SAMPLES {
            return false;
        }
        let Some(frame) = playout(handle) else {
            return false;
        };
        unsafe { samples.cast::<Frame>().write(frame) };
        true
    })
    .unwrap_or(false)
}

#[unsafe(no_mangle)]
pub extern "C" fn pepper_group_close(handle: u64) {
    let _ = catch_unwind(|| close(handle));
}
