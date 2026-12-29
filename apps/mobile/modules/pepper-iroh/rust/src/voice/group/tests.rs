use super::super::{self as voice, tests::DEVICES};
use super::*;
use std::thread;

const A: &str = "aa07905b-d3b8-47e4-a991-a5172212058c";
const B: &str = "bb07905b-d3b8-47e4-a991-a5172212058c";
const C: &str = "cc07905b-d3b8-47e4-a991-a5172212058c";

#[test]
fn mixed_peaks_clip_instead_of_wrapping() {
    let mut frame = [28_000; SAMPLES];
    frame[0] = -28_000;
    let mut other = [9_000; SAMPLES];
    other[0] = -9_000;
    other[1] = -2_000;
    mix(&mut frame, other);
    assert_eq!(frame[..3], [i16::MIN, 26_000, i16::MAX]);
}

// Use a private, unregistered peer to deliberately transmit before local
// approval. All endpoints in this test binary bind to loopback only.
fn peer(handle: u64, slot: u8, edge: &str) -> Arc<Call> {
    let runtime = RUNTIME.as_ref().unwrap();
    let remote = Arc::new(Call::new(edge, false));
    let remote_offer = runtime.block_on(remote.offer()).unwrap();
    let local = offer(handle, slot, edge, true).unwrap();
    thread::scope(|threads| {
        let answering = threads.spawn(|| runtime.block_on(remote.connect(local.as_bytes(), false)));
        assert!(connect(handle, slot, edge, &remote_offer));
        answering.join().unwrap().unwrap();
    });
    remote
}

#[test]
fn pending_media_never_plays_and_failed_join_preserves_retained_slot() {
    let _single_device = DEVICES.lock().unwrap();
    let ordinary = voice::create(A, true).unwrap();
    assert!(create().is_none());
    voice::close(ordinary);
    let h = pepper_group_create();
    assert_ne!(h, 0);
    assert!(create().is_none() && voice::create(A, true).is_none());
    assert!(offer(h, 0, A, true).is_none());
    assert!(offer(h, 3, A, true).is_none());
    assert!(offer(h, 1, "aa07905b-d3b8-17e4-a991-a5172212058c", true).is_none());
    assert!(!admit(h, None, None));

    let remote = peer(h, 2, B);
    assert!(alive(h, 2, B));
    assert!(offer(h, 1, B, true).is_none());
    assert!(mute(h, true));
    let tone = std::array::from_fn(|i| if i % 80 < 40 { 9000 } else { -9000 });
    for _ in 0..12 {
        remote.audio.capture(&tone);
        thread::sleep(Duration::from_millis(20));
        assert!(!capture(h, &tone));
        assert!(playout(h).is_none());
    }
    assert!(!admit(h, Some(B), None));
    let edge = CString::new(B).unwrap();
    assert!(unsafe { pepper_group_admit(h, ptr::null(), edge.as_ptr()) });
    // No pre-admission frame was queued. Subsequent codec ticks may
    // already have generated silence, so check actual samples.
    if let Some(frame) = playout(h) {
        assert!(frame.iter().all(|x| x.unsigned_abs() < 50));
    }
    assert!(!capture(h, &tone));
    assert!(mute(h, false));
    assert!(capture(h, &tone));

    // Cancel the other edge during a real pending accept. A delayed
    // callback for it cannot disturb its replacement or retained B.
    let other = Arc::new(Call::new(A, true));
    let raw = RUNTIME.as_ref().unwrap().block_on(other.offer()).unwrap();
    assert!(offer(h, 1, A, false).is_some());
    thread::scope(|threads| {
        let dialing = threads.spawn(|| connect(h, 1, A, &raw));
        let limit = Instant::now() + Duration::from_secs(1);
        while GROUP
            .read()
            .unwrap()
            .as_ref()
            .unwrap()
            .leg(1, A)
            .unwrap()
            .peer
            .is_none()
        {
            assert!(Instant::now() < limit);
            thread::sleep(Duration::from_millis(2));
        }
        assert!(!admit(h, Some(A), Some(B)));
        assert!(capture(h, &tone));
        assert!(revoke(h, 1, A));
        assert!(!dialing.join().unwrap());
    });
    assert!(offer(h, 1, A, false).is_none());
    let replacement = peer(h, 1, C);
    assert!(!revoke(h, 1, A));
    assert!(!admit(h, Some(A), Some(B)));
    assert!(!admit(h, Some(C), None));
    assert!(admit(h, Some(C), Some(B)));
    assert!(revoke(h, 1, C));
    assert!(active() && alive(h, 2, B) && capture(h, &tone));
    pepper_group_close(h);
    pepper_group_close(h);
    assert!(!capture(h, &tone));
    assert!(!alive(h, 2, B));
    assert!(playout(h).is_none());
    remote.cancel.cancel();
    replacement.cancel.cancel();
    let ordinary = voice::create(A, true).unwrap();
    voice::close(ordinary);
}
