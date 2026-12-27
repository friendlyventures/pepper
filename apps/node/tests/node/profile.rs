use super::*;
use std::fmt::Write;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn rename_reaches_devices_contacts_and_groups_and_survives_restart() -> Result<()> {
    const PROFILE: &str = "/v1/profile";
    let dir = tempfile::tempdir()?;
    let (a, b) = (dir.path().join("a"), dir.path().join("b"));
    let (_relay, addr) = launch(Command::new(BIN).arg("relay"), "--bind").await?;
    let relay = format!("http://{addr}").parse()?;
    let (server, public, phone, key) = owner(&a, &relay, "Alice").await?;
    let (_second, _, remote, _) = owner(&b, &relay, "Bob").await?;
    let desktop = public.recover(&relay, &key, &phone).await?;
    let local = member(&public, &phone, &relay, "Sam").await?;
    let id = phone.link.remote_id().to_string();
    pair(&a, &phone, &b, &remote)?;
    let g = phone
        .call(
            GROUP,
            json!({"action":"create","members":[local.link.remote_id()]}),
            200,
        )
        .await?;
    wait_for(&local, true, 0, |p| p["invitations"][0]["id"] == g["id"]).await?;

    public.call(PROFILE, json!({"name":"A"}), 401).await?;
    for name in ["  ", "\u{200b}", "a\u{202e}b", &"é".repeat(51)] {
        phone.call(PROFILE, json!({"name": name}), 400).await?;
    }
    phone.call(PROFILE, json!({"name":"SAM"}), 409).await?;
    local.call(PROFILE, json!({"name":"alice"}), 409).await?;
    assert_eq!(page(&phone, false, 0).await?["canEditName"], true);
    let saved = phone
        .call(PROFILE, json!({"name":"  Ana María  "}), 200)
        .await?;
    assert_eq!(saved, json!({"ok":true,"name":"Ana María"}));
    assert_eq!(
        page(&desktop, false, 0).await?["account"]["name"],
        "Ana María"
    );
    for contact in [&local, &remote] {
        let p = wait_for(contact, false, 0, |p| {
            p["contacts"][0]["name"] == "Ana María"
        })
        .await?;
        assert_eq!(p["contacts"][0]["id"], id);
        assert_eq!(p["messages"], json!([]));
        assert_eq!(p["unreadCount"], 0);
    }
    assert_eq!(
        page(&local, true, 0).await?["invitations"][0]["inviter"]["name"],
        "Ana María"
    );
    local
        .call(
            GROUP,
            json!({"action":"respond","accept":true,"group":g["id"]}),
            200,
        )
        .await?;
    wait_for(&local, true, 0, |p| p["groups"][0]["name"] == "Ana").await?;

    // The old name becomes available, and the new reservation survives a restart.
    local.call(PROFILE, json!({"name":"Alice"}), 200).await?;
    wait_for(&desktop, true, 0, |p| p["groups"][0]["name"] == "Alice").await?;
    let new_member = member(&public, &phone, &relay, "Sam").await?;
    new_member.expect_contacts(&[(&id, "Ana María")]).await?;
    drop(server);
    let (_again, _) = start(&a, &relay, None).await?;
    let public = Phone::connect(&relay, &id, "").await?;
    let recovered = public.recover(&relay, &key, &phone).await?;
    assert_eq!(
        page(&recovered, false, 0).await?["account"]["name"],
        "Ana María"
    );
    recovered
        .call(PROFILE, json!({"name":"alice"}), 409)
        .await?;
    Ok(())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn profile_photo_syncs_without_messages() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let (a, b) = (dir.path().join("a"), dir.path().join("b"));
    let (_relay, addr) = launch(Command::new(BIN).arg("relay"), "--bind").await?;
    let relay = format!("http://{addr}").parse()?;
    let (_server, public, phone, key) = owner(&a, &relay, "Alice").await?;
    let (_second, other_public, remote, _) = owner(&b, &relay, "Bob").await?;
    let stranger = member(&other_public, &remote, &relay, "Sam").await?;
    let id = phone.link.remote_id().to_string();
    pair(&a, &phone, &b, &remote)?;

    let mut verifier = String::new();
    for byte in Sha256::digest([0x2a; 32]) {
        write!(verifier, "{byte:02x}")?;
    }
    let challenge = phone
        .call(
            "/v1/link/start",
            json!({"platform":"macos", "verifier":verifier}),
            200,
        )
        .await?;
    let approval = phone
        .call("/v1/link/finish", key.assertion(&challenge, &key), 200)
        .await?;
    let login = public
        .call(
            "/v1/link/redeem",
            json!({"grant":approval["grant"], "secret":"2a".repeat(32)}),
            200,
        )
        .await?;
    let desktop = Phone::connect(
        &relay,
        &id,
        login["token"].as_str().context("desktop token")?,
    )
    .await?;

    let jpeg = |shade| -> Result<String> {
        let mut image = Vec::new();
        jpeg_encoder::Encoder::new(&mut image, 80).encode(
            &vec![shade; 160 * 160 * 3],
            160,
            160,
            jpeg_encoder::ColorType::Rgb,
        )?;
        Ok(base64::engine::general_purpose::STANDARD.encode(image))
    };
    let signup = json!({"photo":jpeg(64)?, "initial":true});
    let mut image = Vec::new();
    let mut encoder = png::Encoder::new(&mut image, 160, 160);
    encoder.set_color(png::ColorType::Rgba);
    encoder
        .write_header()?
        .write_image_data(&[32, 64, 128, 192].repeat(160 * 160))?;
    let transparent = base64::engine::general_purpose::STANDARD.encode(image);
    for invalid in [json!("true"), Value::Null] {
        phone
            .call(
                "/v1/profile",
                json!({"photo":signup["photo"],"initial":invalid}),
                400,
            )
            .await?;
    }
    let lookup = json!({"id":id});
    for (version, writer, update) in [
        (1, &phone, signup.clone()),
        (2, &desktop, json!({"photo":transparent, "initial":false})),
        (3, &desktop, json!({"photo":null})),
    ] {
        let expected = json!({"version":version, "photo":update["photo"]});
        writer.call("/v1/profile", update, 200).await?;
        // Simulate a delayed retry on the original phone after each write.
        assert_eq!(
            phone.call("/v1/profile", signup.clone(), 200).await?,
            json!({"ok":true})
        );
        for viewer in [&phone, &desktop, &remote] {
            let sync = wait_for(viewer, false, 0, |p| p["photos"][&id] == version).await?;
            assert_eq!(sync["messages"], json!([]));
            assert_eq!(sync["unreadCount"], 0);
            assert_eq!(
                viewer.call("/v1/photo", lookup.clone(), 200).await?,
                expected
            );
        }
        stranger.call("/v1/photo", lookup.clone(), 403).await?;
        if version == 2 {
            let recovered = public.recover(&relay, &key, &phone).await?;
            assert_eq!(
                recovered.call("/v1/photo", lookup.clone(), 200).await?,
                expected
            );
        }
    }
    Ok(())
}
