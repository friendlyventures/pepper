use super::*;

/// # Safety
/// Supply a valid nul-terminated UTF-8 control object. Free the returned
/// string with pepper_iroh_free. Null denotes a rejected command.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pepper_voice_video(handle: u64, json: *const c_char) -> *mut c_char {
    catch_unwind(|| {
        if json.is_null() {
            return None;
        }
        let json = unsafe { CStr::from_ptr(json) }.to_str().ok()?;
        Some(CString::new(video(handle, json)?).ok()?.into_raw())
    })
    .ok()
    .flatten()
    .unwrap_or(ptr::null_mut())
}

/// # Safety
/// Supply readable, aligned metadata and len readable bytes of one
/// H.264 Annex B access unit. Neither pointer is retained.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pepper_voice_video_send(
    handle: u64,
    meta: *const Metadata,
    data: *const u8,
    len: usize,
) -> bool {
    catch_unwind(|| {
        if meta.is_null() {
            return false;
        }
        // Even a locally oversized AU breaks the reference chain.
        let bytes = if data.is_null() || len > MAX_AU {
            &[]
        } else {
            unsafe { std::slice::from_raw_parts(data, len) }
        };
        video_send(handle, unsafe { *meta }, bytes)
    })
    .unwrap_or(false)
}

/// # Safety
/// Supply writable, aligned metadata and a disjoint writable buffer of
/// capacity bytes (at least 512 KiB). Zero writes nothing.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pepper_voice_video_read(
    handle: u64,
    meta: *mut Metadata,
    data: *mut u8,
    capacity: usize,
) -> usize {
    catch_unwind(|| {
        if meta.is_null() || data.is_null() || capacity < MAX_AU {
            return 0;
        }
        let Some((info, bytes)) = video_read(handle) else {
            return 0;
        };
        if bytes.len() > capacity {
            return 0;
        }
        unsafe {
            ptr::copy_nonoverlapping(bytes.as_ptr(), data, bytes.len());
            meta.write(info);
        }
        bytes.len()
    })
    .unwrap_or(0)
}
