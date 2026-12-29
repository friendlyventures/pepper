//! Native side of tests/calling/group.mjs. One test process per synthetic
//! device. Only offers, control operations and aggregate scores use the pipe.
use super::*;
use serde_json::{Value, json};

fn edge(value: &Value) -> CString {
    CString::new(value.as_str().unwrap()).unwrap()
}

#[test]
#[ignore = "group call controller worker for tests/calling/run.py"]
fn device() {
    let Ok(role) = std::env::var(ROLE) else {
        return;
    };
    let me = role.parse::<usize>().unwrap();
    let h = pepper_group_create();
    assert!(me <= C && h != 0);
    thread::scope(|scope| {
        let (tx, rx) = mpsc::sync_channel(4);
        let mut sender = Some(tx);
        let mut reply = json!(true);
        loop {
            let line = rendezvous(&reply.to_string());
            let cmd: Value = serde_json::from_str(&line).unwrap();
            let slot = cmd[1].as_u64().unwrap_or(0) as u8;
            reply = match cmd[0].as_str().unwrap() {
                "offer" => {
                    let raw = unsafe {
                        pepper_group_offer(
                            h,
                            slot,
                            edge(&cmd[2]).as_ptr(),
                            cmd[3].as_bool().unwrap(),
                        )
                    };
                    assert!(!raw.is_null());
                    let local = unsafe { CStr::from_ptr(raw) }.to_owned();
                    unsafe { crate::pepper_iroh_free(raw) };
                    let (_, addr) = Offer::parse(local.as_bytes()).unwrap();
                    assert!(addr.ip_addrs().all(|ip| ip.ip().is_loopback()));
                    json!(local.to_str().unwrap())
                }
                "connect" => json!(unsafe {
                    pepper_group_connect(h, slot, edge(&cmd[2]).as_ptr(), edge(&cmd[3]).as_ptr())
                }),
                "admit" => {
                    let ids = [edge(&cmd[1]), edge(&cmd[2])];
                    let [first, second] = ids.each_ref().map(|s| {
                        if s.is_empty() {
                            ptr::null()
                        } else {
                            s.as_ptr()
                        }
                    });
                    assert!(pepper_group_mute(h, cmd[3].as_bool().unwrap()));
                    json!(unsafe { pepper_group_admit(h, first, second) })
                }
                "revoke" => json!(unsafe { pepper_group_revoke(h, slot, edge(&cmd[2]).as_ptr()) }),
                "alive" => json!(unsafe { pepper_group_alive(h, slot, edge(&cmd[2]).as_ptr()) }),
                "mute" => json!(pepper_group_mute(h, cmd[1].as_bool().unwrap())),
                "audio" => {
                    let tx = sender.take().unwrap();
                    scope.spawn(move || pump(me, h, tx));
                    json!(true)
                }
                "sample" => json!(sample(me, &rx, cmd[1].as_str().unwrap())),
                "close" => break,
                op => panic!("unexpected operation {op}"),
            };
        }
        drop(rx);
    });
    pepper_group_close(h);
}
