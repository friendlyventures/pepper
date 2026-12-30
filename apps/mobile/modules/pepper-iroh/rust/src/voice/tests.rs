use super::*;
use std::{f32::consts::TAU, thread, time::Instant};

// The native process admits four handles across all simultaneous calls.
pub(super) static DEVICES: Mutex<()> = Mutex::new(());

const ID: &CStr = c"aa07905b-d3b8-47e4-a991-a5172212058c";

struct Device(u64, CString);

impl Device {
    fn new(caller: bool) -> Self {
        Self::open(caller, false)
    }

    fn open(caller: bool, visual: bool) -> Self {
        let handle = unsafe { pepper_voice_create(ID.as_ptr(), caller) };
        assert_ne!(handle, 0);
        if visual {
            let raw = unsafe { pepper_voice_video(handle, cr#"{"op":"enable"}"#.as_ptr()) };
            assert!(!raw.is_null());
            unsafe { crate::pepper_iroh_free(raw) };
        }
        let raw = pepper_voice_offer(handle);
        assert!(!raw.is_null());
        let offer = unsafe { CStr::from_ptr(raw) }.to_owned();
        unsafe { crate::pepper_iroh_free(raw) };
        let (_, remote) = Offer::parse(offer.as_bytes()).unwrap();
        assert!(remote.ip_addrs().all(|ip| ip.ip().is_loopback()));
        Self(handle, offer)
    }

    fn connect(&self, other: &Self) -> bool {
        unsafe { pepper_voice_connect(self.0, other.1.as_ptr()) }
    }

    fn exchange(&self, input: &Frame) -> Frame {
        let mut output = [0; SAMPLES];
        unsafe {
            pepper_voice_capture(self.0, input.as_ptr(), SAMPLES);
            pepper_voice_playout(self.0, output.as_mut_ptr(), SAMPLES);
        }
        output
    }
}

impl Drop for Device {
    fn drop(&mut self) {
        pepper_voice_close(self.0);
    }
}

fn tone(freq: f32) -> Frame {
    std::array::from_fn(|i| (9000.0 * (TAU * freq * i as f32 / 48000.0).sin()) as i16)
}

fn amplitude(frame: &Frame, freq: f32) -> f32 {
    let (x, y) = frame
        .iter()
        .enumerate()
        .fold((0.0, 0.0), |(x, y), (i, &v)| {
            let (s, c) = (TAU * freq * i as f32 / 48000.0).sin_cos();
            (x + s * v as f32, y + c * v as f32)
        });
    2.0 * x.hypot(y) / SAMPLES as f32
}

#[test]
fn capture_survives_a_concurrent_lookup_but_yields_to_teardown() {
    let _guard = DEVICES.lock().unwrap();
    let handle = create(ID.to_str().unwrap(), true).unwrap();
    lookup(handle).unwrap().alive.store(true, SeqCst);
    let frame = tone(600.0);
    {
        let _reader = CALLS.read().unwrap();
        assert!(capture(handle, &frame));
    }
    {
        let _writer = CALLS.write().unwrap();
        assert!(!capture(handle, &frame));
    }
    close(handle);
    assert!(!capture(handle, &frame));
}

#[test]
fn duplex_opus_over_loopback() {
    let _guard = DEVICES.lock().unwrap();
    let setup = Instant::now();
    let a = Device::new(true);
    let b = Device::new(false);
    assert!(!unsafe { pepper_voice_connect(a.0, c"{\"id\":\"bad\",\"ips\":[]}".as_ptr()) });
    thread::scope(|s| {
        let answer = s.spawn(|| b.connect(&a));
        assert!(a.connect(&b));
        assert!(answer.join().unwrap());
    });
    let started = Instant::now();
    assert!(pepper_voice_alive(a.0) && pepper_voice_alive(b.0));
    let mut first = [None; 2];
    let mut received = [0; 2];
    let mut quiet = 0;
    let mut resumed = 0;
    let ta = tone(600.0);
    let tb = tone(1100.0);
    for i in 0..100 {
        let tick = started + Duration::from_millis(i * 20);
        thread::sleep(tick.saturating_duration_since(Instant::now()));
        if i == 45 {
            assert!(pepper_voice_mute(a.0, true));
        }
        if i == 75 {
            assert!(pepper_voice_mute(a.0, false));
        }
        let outputs = [a.exchange(&ta), b.exchange(&tb)];
        for (j, (expected, local)) in [(1100., 600.), (600., 1100.)].into_iter().enumerate() {
            let amp = amplitude(&outputs[j], expected);
            if amp > 1500. && amp > 4. * amplitude(&outputs[j], local) {
                first[j].get_or_insert(started.elapsed());
                received[j] += 1;
                if j == 1 && i >= 75 {
                    resumed += 1;
                }
            }
            if j == 1 && (55..75).contains(&i) && amp < 50. {
                quiet += 1;
            }
        }
    }
    eprintln!(
        "Loopback setup {:?}, first remote tones {first:?}, matching decoded tone frames {received:?} / [100, 70], muted {quiet}/20, resumed {resumed}/25",
        started.duration_since(setup)
    );
    assert!(received[0] >= 85 && received[1] >= 55);
    assert_eq!(quiet, 20);
    assert!(resumed >= 14);
    pepper_voice_close(a.0);
    assert!(!pepper_voice_alive(a.0));
    assert!(!unsafe { pepper_voice_capture(a.0, ta.as_ptr(), SAMPLES) });
    assert!(!unsafe { pepper_voice_playout(b.0, [0i16; SAMPLES].as_mut_ptr(), SAMPLES - 1) });
    for _ in 0..100 {
        if !pepper_voice_alive(b.0) {
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }
    assert!(!pepper_voice_alive(b.0));
}

#[test]
fn hangup_interrupts_pending_accept() {
    let _guard = DEVICES.lock().unwrap();
    for allow_probe in [false, true] {
        let a = Device::new(true);
        let mut b = Device::new(false);
        if allow_probe {
            confirm_observer(&mut b, &a);
        }
        thread::scope(|s| {
            let pending = s.spawn(|| {
                if allow_probe {
                    unsafe { pepper_voice_connect_observed(b.0, a.1.as_ptr()) }
                } else {
                    b.connect(&a)
                }
            });
            for _ in 0..100 {
                if lookup(b.0).unwrap().endpoint.lock().unwrap().is_none() {
                    break;
                }
                thread::sleep(Duration::from_millis(5));
            }
            assert!(!pending.is_finished());
            let start = Instant::now();
            pepper_voice_close(b.0);
            assert!(!pending.join().unwrap());
            assert!(start.elapsed() < Duration::from_secs(1));
            assert!(!pepper_voice_alive(b.0));
        });
    }
}

fn observer() -> (iroh::Endpoint, CString, CString) {
    use iroh::{Endpoint, RelayMode, endpoint::presets};
    let home = RUNTIME.as_ref().unwrap().block_on(async {
        Endpoint::builder(presets::Minimal)
            .clear_ip_transports()
            .bind_addr("127.0.0.1:0")
            .unwrap()
            .relay_mode(RelayMode::Disabled)
            .alpns(vec![pepper_relays::voice::observation::PROTOCOL.to_vec()])
            .bind()
            .await
            .unwrap()
    });
    let id = CString::new(home.id().to_string()).unwrap();
    let addr = CString::new(Offer::encode(&home.addr()).unwrap()).unwrap();
    (home, id, addr)
}

fn confirm_observer(a: &mut Device, other: &Device) {
    use pepper_relays::voice::observation::Permit;
    let runtime = RUNTIME.as_ref().unwrap();
    let (home, paired, addr) = observer();
    let (id, _) = Offer::parse(a.1.as_bytes()).unwrap();
    let wrong = CString::new(id.to_string()).unwrap();
    assert!(!unsafe { pepper_voice_probe(a.0, wrong.as_ptr(), addr.as_ptr()) });
    let permit = Permit::new(id, tokio::time::Instant::now() + Duration::from_secs(5));
    let server = runtime.spawn(async move {
        let incoming = home.accept().await.unwrap().await.unwrap();
        let report = permit.observe(&incoming).unwrap();
        (
            home,
            incoming,
            CString::new(Offer::encode(&report).unwrap()).unwrap(),
        )
    });
    assert!(unsafe { pepper_voice_probe(a.0, paired.as_ptr(), addr.as_ptr()) });
    let (_home, _incoming, report) = runtime.block_on(server).unwrap();
    assert_eq!(report, a.1);
    assert!(unsafe { pepper_voice_confirm(other.0, paired.as_ptr(), report.as_ptr()) }.is_null());
    let revised = unsafe { pepper_voice_confirm(a.0, paired.as_ptr(), report.as_ptr()) };
    assert!(!revised.is_null());
    a.1 = unsafe { CStr::from_ptr(revised) }.to_owned();
    unsafe { crate::pepper_iroh_free(revised) };
    assert_eq!(a.1, report);
    assert!(unsafe { pepper_voice_confirm(a.0, paired.as_ptr(), report.as_ptr()) }.is_null());
}

#[test]
fn observed_offer_is_single_use_and_supports_simultaneous_dial() {
    let _guard = DEVICES.lock().unwrap();
    let mut a = Device::new(true);
    let mut b = Device::new(false);
    confirm_observer(&mut a, &b);
    confirm_observer(&mut b, &a);
    thread::scope(|s| {
        let answer = s.spawn(|| unsafe { pepper_voice_connect_observed(b.0, a.1.as_ptr()) });
        assert!(unsafe { pepper_voice_connect_observed(a.0, b.1.as_ptr()) });
        assert!(answer.join().unwrap());
    });
    assert!(alive(a.0) && alive(b.0));
}

#[test]
fn hangup_interrupts_probe_and_timeout_preserves_ordinary_dial() {
    let _guard = DEVICES.lock().unwrap();
    let runtime = RUNTIME.as_ref().unwrap();
    let (home, paired, addr) = observer();
    let a = Device::new(true);
    thread::scope(|s| {
        let pending =
            s.spawn(|| unsafe { pepper_voice_probe(a.0, paired.as_ptr(), addr.as_ptr()) });
        let _unanswered = runtime.block_on(async {
            timeout(Duration::from_secs(1), home.accept())
                .await
                .unwrap()
                .unwrap()
        });
        assert!(!pending.is_finished());
        let start = Instant::now();
        close(a.0);
        assert!(!pending.join().unwrap());
        assert!(start.elapsed() < Duration::from_millis(300));
    });
    let a = Device::new(true);
    let b = Device::new(false);
    assert!(!unsafe { pepper_voice_probe(a.0, paired.as_ptr(), addr.as_ptr()) });
    assert!(unsafe { pepper_voice_confirm(a.0, paired.as_ptr(), a.1.as_ptr()) }.is_null());
    thread::scope(|s| {
        let answer = s.spawn(|| b.connect(&a));
        assert!(a.connect(&b));
        assert!(answer.join().unwrap());
    });
}

#[path = "home_tests.rs"]
mod home_tests;

#[path = "mesh_tests.rs"]
mod mesh_tests;
