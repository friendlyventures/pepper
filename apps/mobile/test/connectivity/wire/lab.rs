// Exercise the real authenticated device service and durable node outbox.
include!(concat!(env!("CARGO_MANIFEST_DIR"), "/src/main.rs"));

mod lab {
    use super::{Shared, Store, federation};
    use anyhow::{Context, Result, ensure};
    use base64::{Engine, engine::general_purpose::STANDARD};
    use iroh::{Endpoint, EndpointId, RelayMode, endpoint::presets};
    use iroh_relay::server::{RelayConfig, Server, ServerConfig};
    use pepper_node::device::{DEVICE_PROTOCOL, DeviceSessions, Transfer};
    use pepper_relays::{Relays, wire};
    use serde_json::{Value, json};
    use tokio::time::{Duration, Instant, sleep, timeout};
    use uuid::Uuid;

    const SYNC: &str = "/v1/sync?after=0";
    const IMAGE: &str = "/v1/messages/image";

    struct Phone {
        sessions: DeviceSessions,
        home: EndpointId,
        token: String,
        progress: std::sync::Mutex<Vec<f64>>,
    }

    impl Phone {
        async fn start(store: Store, relays: &Relays) -> Result<Self> {
            let home = store.account.id;
            let token = store.test_device()?;
            let node = wire::endpoint(store.key.clone())
                .alpns(vec![DEVICE_PROTOCOL.to_vec()])
                .bind()
                .await?;
            ensure!(node.bound_sockets().is_empty());
            // Separate loopback relay for home-to-home federation. It has no
            // device ALPN and the phones never learn its address.
            let peer = Endpoint::builder(presets::Minimal)
                .clear_ip_transports()
                .secret_key(store.key.clone())
                .relay_mode(RelayMode::custom(relays.urls().iter().cloned()))
                .alpns(
                    [
                        "federation/3",
                        "federation/2",
                        "federation/1",
                        "activity/8",
                        "activity/3",
                        "activity/1",
                        "attachments/1",
                        "large-files/1",
                    ]
                    .map(|s| format!("pepper/{s}").into_bytes())
                    .to_vec(),
                )
                .bind()
                .await?;
            ensure!(peer.bound_sockets().is_empty());
            timeout(Duration::from_secs(8), peer.online()).await?;
            let db = Shared::new(store);
            tokio::spawn(federation::listen(db.clone(), node));
            tokio::spawn(federation::listen(db.clone(), peer.clone()));
            tokio::spawn(federation::dispatch(db, peer, relays.clone()));
            Ok(Self {
                sessions: DeviceSessions::new(wire::Relays),
                home,
                token,
                progress: Default::default(),
            })
        }

        async fn request(&self, path: &str, body: &Value) -> Result<Value> {
            let mut frame = json!({"path":path,"token":self.token});
            if !body.is_null() {
                frame["body"] = body.clone();
            }
            let data = serde_json::to_vec(&frame)?;
            let report = |value: Option<f64>| {
                if let Some(fraction) = value {
                    self.progress.lock().unwrap().push(fraction);
                }
            };
            let raw = match path {
                IMAGE => {
                    self.sessions
                        .upload_lane()
                        .await
                        .client()
                        .exchange_with_progress(
                            self.home,
                            &data,
                            Some(Transfer::Upload {
                                report: &report,
                                commit: &|| true,
                            }),
                            &|_| {},
                        )
                        .await
                }
                "/v1/image" => {
                    self.sessions
                        .download(self.home, &data, &report, &|_| {})
                        .await
                }
                _ => {
                    self.sessions
                        .requests
                        .lock()
                        .await
                        .exchange(self.home, &data)
                        .await
                }
            }
            .map_err(anyhow::Error::from_boxed)?;
            let reply: Value = serde_json::from_slice(&raw)?;
            ensure!(
                reply["status"] == 200,
                "{path} returned {}",
                reply["status"]
            );
            Ok(reply["body"].clone())
        }

        async fn sync(&self) -> Result<Value> {
            self.request(SYNC, &Value::Null).await
        }

        async fn wait_for(&self, check: impl Fn(&Value) -> bool) -> Result<Value> {
            timeout(Duration::from_secs(15), async {
                loop {
                    let page = self.sync().await?;
                    if check(&page) {
                        return Ok(page);
                    }
                    sleep(Duration::from_millis(75)).await;
                }
            })
            .await
            .context("sync did not converge")?
        }
    }

    async fn transition(phone: &Phone, retire: bool) -> Result<Value> {
        // Retire the old route permanently, or deliver the same network hint
        // while a healthy slow reply is still in flight. In both cases queue
        // foreground work on the same request lane behind a cached read.
        let before = wire::report();
        wire::block(false, retire);
        let sync = phone.sync();
        let resume = async {
            timeout(Duration::from_secs(2), async {
                let (dir, counter) = if retire {
                    ("down", "outage")
                } else {
                    ("up", "sent")
                };
                while wire::report()[dir][counter] == before[dir][counter] {
                    sleep(Duration::from_millis(5)).await;
                }
            })
            .await?;
            ensure!(phone.sessions.requests.try_lock().is_err());
            let started = Instant::now();
            if retire {
                wire::handoff();
            }
            phone.sessions.network_change().await;
            let network_ms = started.elapsed().as_millis();
            let mut lane = phone.sessions.requests.lock().await;
            let lock_ms = started.elapsed().as_millis();
            let frame = json!({"path":SYNC,"token":phone.token});
            let raw = lane
                .exchange(phone.home, &serde_json::to_vec(&frame)?)
                .await
                .map_err(anyhow::Error::from_boxed)?;
            ensure!(serde_json::from_slice::<Value>(&raw)?["status"] == 200);
            ensure!(
                (wire::report()["endpoints"] != before["endpoints"]) == retire,
                "unexpected endpoint rotation"
            );
            Ok(
                json!({"network_change_ms":network_ms,"acquired_ms":lock_ms,"next_sync_ms":started.elapsed().as_millis()}),
            )
        };
        let (_, timings) = tokio::try_join!(sync, resume)?;
        Ok(timings)
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn workflow() -> Result<()> {
        let profile = std::env::var("WIRE_PROFILE")?;
        let dir = tempfile::tempdir()?;
        let a = Store::open(&dir.path().join("alice"), Some("Alice"))?;
        let b = Store::open(&dir.path().join("bob"), Some("Bob"))?;
        a.peer(b.account.id, "Bob")?;
        b.peer(a.account.id, "Alice")?;
        wire::install(&profile, a.account.id);
        let mut config = ServerConfig::default();
        config.relay = Some(RelayConfig::new(([127, 0, 0, 1], 0)));
        let server = Server::spawn(config).await?;
        let relays = Relays::configured(vec![
            format!("http://{}", server.http_addr().unwrap()).parse()?,
        ])
        .unwrap();
        let alice = Phone::start(a, &relays).await?;
        let bob = Phone::start(b, &relays).await?;
        let started = Instant::now();
        ensure!(alice.sync().await?["messages"] == json!([]));
        let cold_ms = started.elapsed().as_millis();
        let mut result = json!({"profile":profile,"cold_sync_ms":cold_ms});
        if profile == "handoff" {
            result["stale"] = transition(&alice, true).await?;
        } else if matches!(profile.as_str(), "mobile" | "high-latency") {
            result["healthy"] = transition(&alice, false).await?;
        }

        let message = json!({"peer":bob.home,"submissionId":Uuid::new_v4(),"body":"Test message"});
        let started = Instant::now();
        if profile == "handoff" {
            wire::block(false, true);
            let before = wire::report();
            ensure!(
                timeout(
                    Duration::from_secs(1),
                    alice.request("/v1/messages", &message)
                )
                .await
                .is_err()
            );
            ensure!(wire::report()["down"]["outage"] != before["down"]["outage"]);
            // Peer delivery proves the node committed before the replay.
            bob.wait_for(|p| p["messages"][0]["body"] == "Test message")
                .await?;
            wire::handoff();
            alice.sessions.network_change().await;
        }
        let sent = alice.request("/v1/messages", &message).await?;
        result["send_ms"] = json!(started.elapsed().as_millis());
        let id = sent["message"]["id"].as_str().context("message ID")?;
        let duplicate = alice.request("/v1/messages", &message).await?;
        ensure!(duplicate["message"]["id"] == id);
        bob.wait_for(|p| p["messages"][0]["id"] == id).await?;
        alice
            .wait_for(|p| p["messages"][0]["status"] == "delivered")
            .await?;
        bob.request(
            "/v1/activity",
            &json!({"peer":alice.home,"receipts":[{"id":id,"read":true}]}),
        )
        .await?;
        alice
            .wait_for(|p| p["messages"][0]["status"] == "read")
            .await?;
        result["read_ms"] = json!(started.elapsed().as_millis());

        let bytes = vec![0x85; 216 * 1024];
        let data = STANDARD.encode(&bytes);
        let upload = json!({"peer":bob.home,"submissionId":Uuid::new_v4(),"body":"test file",
        "image":{"kind":"file","name":"fixture.bin","size":bytes.len(),"jpeg":data}});
        let started = Instant::now();
        let probe = async {
            let bytes_before = wire::report()["up"]["bytes"].as_u64().unwrap();
            while wire::report()["up"]["bytes"].as_u64().unwrap() < bytes_before + 64 * 1024 {
                sleep(Duration::from_millis(5)).await;
            }
            if profile == "handoff" {
                // A shorter, bidirectional radio interruption keeps the same route.
                // Its in-flight upload must recover without starting another send.
                let old = wire::report();
                wire::block(true, true);
                sleep(Duration::from_millis(750)).await;
                wire::block(false, false);
                ensure!(wire::report()["up"]["outage"] != old["up"]["outage"]);
            }
            let probe = Instant::now();
            alice.sync().await?;
            Ok(probe.elapsed().as_millis())
        };
        let send = async {
            let reply = alice.request(IMAGE, &upload).await?;
            Ok((reply, started.elapsed().as_millis()))
        };
        let ((sent, upload_ms), probe_ms) = tokio::try_join!(send, probe)?;
        result["upload_probe_ms"] = json!(probe_ms);
        let progress = std::mem::take(&mut *alice.progress.lock().unwrap());
        ensure!(progress.iter().any(|v| *v > 0.0 && *v < 1.0));
        result["upload_samples"] = json!(progress.len());
        result["upload_ms"] = json!(upload_ms);
        let file = sent["message"]["id"].as_str().context("file ID")?;
        let target = json!({"sender":alice.home,"id":file});
        let inbox = bob.wait_for(|p| p["messages"][1]["id"] == file).await?;
        ensure!(inbox["messages"].as_array().unwrap().len() == 2);
        ensure!(bob.request("/v1/image", &target).await?["jpeg"] == data);
        let started = Instant::now();
        ensure!(alice.request("/v1/image", &target).await?["jpeg"] == data);
        result["download_ms"] = json!(started.elapsed().as_millis());
        let progress = std::mem::take(&mut *alice.progress.lock().unwrap());
        ensure!(progress.last() == Some(&1.0) && progress.iter().any(|v| *v > 0.0 && *v < 1.0));
        result["download_samples"] = json!(progress.len());
        let outbox = alice
            .wait_for(|p| p["messages"][1]["status"] == "delivered")
            .await?;
        ensure!(outbox["messages"].as_array().unwrap().len() == 2);
        let report = wire::report();
        for direction in ["up", "down"] {
            ensure!(report[direction]["bytes"].as_u64().unwrap() > data.len() as u64);
            if matches!(profile.as_str(), "mobile" | "burst") {
                ensure!(report[direction]["loss"] != 0);
            }
        }
        result["wire"] = report;
        result["file_bytes"] = json!(bytes.len());
        result["messages_each"] = json!(2);
        println!("WIRE {result}");
        server.shutdown().await?;
        Ok(())
    }
}
