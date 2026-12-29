//! Three isolated devices, one capture and one mixed playout each. Anonymous
//! test pipes stand in for signaling and the unanimous admission decision.
//! No hardware, user identities, room protocol, forwarding or public relays.
//! From the native crate on macOS:
//! cargo test --offline --locked -j2 --lib -- --ignored --exact voice::tests::mesh_tests::three_way_audio --nocapture
use super::*;
use group::*;
use std::{
    io::{self, BufRead, BufReader, Write},
    process::{Child, Command, Stdio},
    sync::mpsc::{self, Receiver},
};

#[path = "mesh_controller.rs"]
mod controller;

const A: usize = 0;
const B: usize = 1;
const C: usize = 2;
const HZ: [f32; 3] = [550., 1250., 2050.];
const WAIT: Duration = Duration::from_secs(15);
const ROLE: &str = "PEPPER_TEST_MESH_MEMBER";

// Each device has a separate runtime and one native audio session.
struct Member(Child, Receiver<String>);

impl Member {
    fn new(me: usize) -> Self {
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--ignored",
                "--exact",
                "voice::tests::mesh_tests::member",
                "--nocapture",
            ])
            .env(ROLE, me.to_string())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let stdout = child.stdout.take().unwrap();
        let (tx, rx) = mpsc::channel();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if let Some(message) = line.strip_prefix("MESH ") {
                    if tx.send(message.to_owned()).is_err() {
                        break;
                    }
                } else if let Some(report) = line.strip_prefix("REPORT ") {
                    eprintln!("{report}");
                }
            }
        });
        Self(child, rx)
    }

    fn read(&self) -> String {
        self.1.recv_timeout(WAIT).expect("bounded member response")
    }

    fn write(&mut self, text: &str) {
        writeln!(self.0.stdin.as_mut().unwrap(), "{text}").unwrap();
    }
}

impl Drop for Member {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn link(members: &mut [Member; 3], a: usize, b: usize) {
    let left = members[a].read();
    let right = members[b].read();
    members[a].write(&right);
    members[b].write(&left);
}

// Release everyone only after each worker has reached this exact point.
fn barrier(members: &mut [Member; 3], phase: &str) {
    for m in &*members {
        assert_eq!(m.read(), phase);
    }
    for m in members {
        m.write(phase);
    }
}

#[test]
#[ignore = "manual loopback feasibility experiment, three isolated workers"]
fn three_way_audio() {
    let start = Instant::now();
    let mut members = [A, B, C].map(Member::new);
    link(&mut members, A, B);
    barrier(&mut members, "initial");
    link(&mut members, A, C);
    barrier(&mut members, "pair");
    eprintln!(
        "initial setup including process starts {:?}",
        start.elapsed()
    );
    barrier(&mut members, "held");
    let join = Instant::now();
    link(&mut members, B, C);
    barrier(&mut members, "ready");
    eprintln!("final edge setup {:?}", join.elapsed());
    for phase in ["admit", "mute", "resume", "leave", "finish"] {
        barrier(&mut members, phase);
    }
    for mut m in members {
        drop(m.0.stdin.take());
        assert!(m.0.wait().unwrap().success());
    }
}

fn rendezvous(message: &str) -> String {
    println!("\nMESH {message}");
    io::stdout().flush().unwrap();
    let mut line = String::new();
    assert!(io::stdin().read_line(&mut line).unwrap() > 0);
    line.trim().to_owned()
}

fn sync(phase: &str) {
    assert_eq!(rendezvous(phase), phase);
}

const AB: &CStr = c"00000000-0000-4000-8000-000000000001";
const AC: &CStr = c"00000000-0000-4000-8000-000000000002";
const BC: &CStr = c"00000000-0000-4000-8000-000000000003";

fn join(handle: u64, slot: u8, edge: &CStr, caller: bool) {
    let raw = unsafe { pepper_group_offer(handle, slot, edge.as_ptr(), caller) };
    assert!(!raw.is_null());
    let local = unsafe { CStr::from_ptr(raw) }.to_owned();
    unsafe { crate::pepper_iroh_free(raw) };
    let remote = CString::new(rendezvous(local.to_str().unwrap())).unwrap();
    let (_, addr) = Offer::parse(remote.as_bytes()).unwrap();
    assert!(addr.ip_addrs().all(|ip| ip.ip().is_loopback()));
    unsafe {
        assert!(pepper_group_connect(
            handle,
            slot,
            edge.as_ptr(),
            remote.as_ptr()
        ));
        assert!(pepper_group_alive(handle, slot, edge.as_ptr()));
    }
}

// Supply one microphone frame and inspect a single local speaker mix.
// The audio clock keeps running during every control operation.
fn pump(me: usize, h: u64, tx: mpsc::SyncSender<Option<Frame>>) {
    let input = tone(HZ[me]);
    let start = Instant::now();
    let (mut misses, mut longest) = (0, 0);
    for tick in 0..1500 {
        thread::sleep(
            (start + Duration::from_millis(tick * 20)).saturating_duration_since(Instant::now()),
        );
        let mut pcm = [0; SAMPLES];
        let frame = unsafe {
            pepper_group_capture(h, input.as_ptr(), SAMPLES);
            pepper_group_playout(h, pcm.as_mut_ptr(), SAMPLES).then_some(pcm)
        };
        // B keeps hearing A, even when B is muted or C joins or leaves.
        if me == B && tick >= 10 {
            if frame.as_ref().is_some_and(|f| amplitude(f, HZ[A]) > 1500.) {
                misses = 0;
            } else {
                misses += 1;
                longest = longest.max(misses);
            }
        }
        if let Err(mpsc::TrySendError::Disconnected(_)) = tx.try_send(frame) {
            if me == B {
                println!("REPORT A→B longest gap: {longest} consecutive missing frames");
                assert!(longest <= 5);
            }
            return;
        }
    }
    panic!("mesh experiment exceeded 30 seconds");
}

fn sample(me: usize, rx: &Receiver<Option<Frame>>, phase: &str) -> usize {
    rx.try_iter().for_each(drop);
    let pair = matches!(phase, "pair" | "pending" | "left");
    let expected = [A, B, C]
        .map(|peer| peer != me && !(pair && me.max(peer) == C) && !(phase == "muted" && peer == B));
    let mut good = 0;
    for tick in 0..60 {
        let frame = rx.recv_timeout(Duration::from_secs(1)).unwrap();
        if pair && me == C {
            assert!(frame.is_none(), "unadmitted device received audio");
            continue;
        }
        let Some(pcm) = frame else {
            continue;
        };
        let amps = HZ.map(|hz| amplitude(&pcm, hz));
        if tick < 10 && phase == "muted" {
            continue;
        }
        for (i, &amp) in amps.iter().enumerate() {
            assert!(
                expected[i] || amp < 350.,
                "unexpected tone {i}→{me} {phase}: {amps:?}"
            );
        }
        // Both remote frequencies must be audible in the SAME mixed frame.
        if tick >= 10 && (0..3).all(|i| !expected[i] || amps[i] > 1500.) {
            good += 1;
        }
    }
    if pair && me == C {
        println!("REPORT member={me} {phase} silent");
    } else {
        println!("REPORT member={me} {phase} complete mixes={good}/50");
        assert!(good >= 45, "{phase} member={me}: {good}/50");
    }
    good
}

#[test]
#[ignore = "worker for three_way_audio"]
fn member() {
    let Ok(role) = std::env::var(ROLE) else {
        return;
    };
    let me = role.parse::<usize>().unwrap();
    assert!(me < 3);
    let h = pepper_group_create();
    assert_ne!(h, 0);
    let (first, second) = [(AB, AC), (AB, BC), (AC, BC)][me];

    if me != C {
        join(h, 1, AB, me == A);
    }
    sync("initial");
    if me != C {
        assert!(unsafe { pepper_group_admit(h, AB.as_ptr(), ptr::null()) });
    }
    if me != B {
        join(h, if me == A { 2 } else { 1 }, AC, me == A);
    }
    sync("pair");
    thread::scope(|s| {
        let (tx, rx) = mpsc::sync_channel(4);
        s.spawn(move || pump(me, h, tx));
        sample(me, &rx, "pair");
        sync("held");
        if me != A {
            join(h, 2, BC, me == B);
        }
        // Even a fully connected mesh stays at two until all three agree.
        assert!(!unsafe { pepper_group_admit(h, second.as_ptr(), first.as_ptr()) });
        sync("ready");
        sample(me, &rx, "pending");
        sync("admit");
        assert!(unsafe { pepper_group_admit(h, first.as_ptr(), second.as_ptr()) });
        sample(me, &rx, "all");
        for (phase, muted) in [("mute", true), ("resume", false)] {
            sync(phase);
            if me == B {
                assert!(pepper_group_mute(h, muted));
            }
            sample(me, &rx, if muted { "muted" } else { "resumed" });
        }
        sync("leave");
        unsafe {
            assert!(pepper_group_revoke(h, 2, second.as_ptr()));
            assert!(!pepper_group_alive(h, 2, second.as_ptr()));
            if me == C {
                assert!(pepper_group_revoke(h, 1, first.as_ptr()));
            } else {
                assert!(pepper_group_alive(h, 1, AB.as_ptr()));
            }
        }
        sample(me, &rx, "left");
        sync("finish");
    });
    pepper_group_close(h);
    assert!(!pepper_group_mute(h, false));
}
