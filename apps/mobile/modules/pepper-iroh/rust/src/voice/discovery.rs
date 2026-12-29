//! Optional discovery between creating the local offer and dialing.
//! Never accept a caller-supplied observer or cache a report across calls.
use super::*;

impl Prepared {
    pub(super) async fn observe(&mut self, paired: EndpointId, home: EndpointAddr) {
        self.proof = timeout(
            Duration::from_millis(750),
            self.socket.probe_home(paired, Some(home)),
        )
        .await
        .ok()
        .and_then(Result::ok)
        .map(|pending| pending.into_proof());
    }
}

impl Call {
    pub(super) async fn probe(&self, paired: EndpointId, home: EndpointAddr) -> Option<()> {
        // Move the socket out so no mutex is held across the network wait.
        let mut prepared = {
            let mut slot = self.endpoint.lock().ok()?;
            if slot.as_ref()?.proof.is_some() {
                return None;
            }
            slot.take()?
        };
        prepared.observe(paired, home).await;
        let success = prepared.proof.is_some();
        // A timeout still leaves the original offer usable for ordinary setup.
        *self.endpoint.lock().ok()? = Some(prepared);
        success.then_some(())
    }
}

/// On a worker, after a permit is issued by the local account's paired home,
/// probe that home's authenticated IP-only offer. Use the original local
/// offer unchanged on failure. Serialize probe, confirm and connect per call.
pub fn probe(handle: u64, paired: &str, home: &str) -> bool {
    let (Some(call), Some(paired), Some((id, home)), Ok(runtime)) = (
        lookup(handle),
        endpoint_id(paired),
        Offer::parse(home.as_bytes()),
        RUNTIME.as_ref(),
    ) else {
        return false;
    };
    if id != paired {
        return false;
    }
    runtime.block_on(async {
        tokio::select! {
            biased;
            _ = call.cancel.cancelled() => false,
            result = call.probe(paired, home) => result.is_some() && !call.cancel.is_cancelled(),
        }
    })
}

/// Consume the one-shot report from the authenticated owner channel. The
/// paired ID must come from that channel, independently of the report body.
/// Return a revised local offer for this accepted call and generation only.
pub fn confirm(handle: u64, paired: &str, report: &str) -> Option<String> {
    let call = lookup(handle)?;
    let mut slot = call.endpoint.lock().ok()?;
    let prepared = slot.as_mut()?;
    let proof = prepared.proof.take()?;
    let (_, report) = Offer::parse_limited(report.as_bytes(), 1)?;
    let addr = proof
        .confirm(&prepared.socket, endpoint_id(paired)?, &call.id, 1, report)
        .ok()?;
    let json = Offer::encode(&addr)?;
    (!call.cancel.is_cancelled()).then_some(json)
}

/// # Safety
/// On a worker, pass valid nul-terminated local paired ID and authenticated
/// home offer strings. Do not pass the call peer's address as the home.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pepper_voice_probe(
    handle: u64,
    paired: *const c_char,
    home: *const c_char,
) -> bool {
    catch_unwind(|| {
        if paired.is_null() || home.is_null() {
            return None;
        }
        let paired = unsafe { CStr::from_ptr(paired) }.to_str().ok()?;
        let home = unsafe { CStr::from_ptr(home) }.to_str().ok()?;
        Some(probe(handle, paired, home))
    })
    .ok()
    .flatten()
    .unwrap_or(false)
}

/// # Safety
/// Pass valid nul-terminated paired ID and report strings from the authenticated
/// owner channel. Release the new offer with pepper_iroh_free.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pepper_voice_confirm(
    handle: u64,
    paired: *const c_char,
    report: *const c_char,
) -> *mut c_char {
    catch_unwind(|| {
        if paired.is_null() || report.is_null() {
            return None;
        }
        let paired = unsafe { CStr::from_ptr(paired) }.to_str().ok()?;
        let report = unsafe { CStr::from_ptr(report) }.to_str().ok()?;
        Some(
            CString::new(confirm(handle, paired, report)?)
                .ok()?
                .into_raw(),
        )
    })
    .ok()
    .flatten()
    .unwrap_or(ptr::null_mut())
}
