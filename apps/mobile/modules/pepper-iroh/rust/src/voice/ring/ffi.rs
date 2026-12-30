use super::*;

// The caller owns the input for the duration of pepper_ring_open. Inspect
// at most the exact field length plus its terminator, even on invalid input.
unsafe fn field<'a>(value: *const c_char, length: usize) -> Option<&'a str> {
    if value.is_null() {
        return None;
    }
    for index in 0..=length {
        if unsafe { *value.add(index) } == 0 {
            if index != length {
                return None;
            }
            return std::str::from_utf8(unsafe {
                std::slice::from_raw_parts(value.cast(), length)
            })
            .ok();
        }
    }
    None
}

/// # Safety
/// Supply valid NUL-terminated UTF-8 strings from the locally paired account,
/// secure device storage and the opaque incoming event respectively.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pepper_ring_open(
    paired: *const c_char,
    credential: *const c_char,
    event: *const c_char,
    expires_at_ms: u64,
) -> u64 {
    catch_unwind(|| unsafe {
        open(
            field(paired, 64)?,
            field(credential, 70)?,
            field(event, 36)?,
            expires_at_ms,
        )
    })
    .ok()
    .flatten()
    .unwrap_or(0)
}

/// Free a non-null result with pepper_iroh_free.
#[unsafe(no_mangle)]
pub extern "C" fn pepper_ring_status(handle: u64) -> *mut c_char {
    catch_unwind(|| Some(CString::new(status(handle)?).ok()?.into_raw()))
        .ok()
        .flatten()
        .unwrap_or(ptr::null_mut())
}

#[unsafe(no_mangle)]
pub extern "C" fn pepper_ring_presented(handle: u64) -> bool {
    catch_unwind(|| presented(handle)).unwrap_or(false)
}

#[unsafe(no_mangle)]
pub extern "C" fn pepper_ring_answer(handle: u64) -> bool {
    catch_unwind(|| answer(handle)).unwrap_or(false)
}

#[unsafe(no_mangle)]
pub extern "C" fn pepper_ring_decline(handle: u64) -> bool {
    catch_unwind(|| decline(handle)).unwrap_or(false)
}

#[unsafe(no_mangle)]
pub extern "C" fn pepper_ring_audio(handle: u64, active: bool, muted: bool) -> u64 {
    catch_unwind(|| audio(handle, active, muted))
        .ok()
        .flatten()
        .unwrap_or(0)
}

#[unsafe(no_mangle)]
pub extern "C" fn pepper_ring_close(handle: u64) {
    let _ = catch_unwind(|| close(handle));
}
