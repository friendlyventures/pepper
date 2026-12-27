#![cfg(any(target_os = "macos", target_os = "windows"))]
use pepper_iroh_native::desktop_link_request;
use pepper_relays::{Relays, device::Client};
use data_encoding::{BASE64URL_NOPAD, HEXLOWER};
use ring::digest::{SHA256, digest};
use serde_json::{Value, json};
use std::{ffi::CString, time::Duration};

#[test]
#[ignore = "Run pepper-node relay --bind 127.0.0.1:47568 before testing"]
fn approve_only_from_scanning_phone() {
    tokio::runtime::Runtime::new().unwrap().block_on(async {
        let relays = Relays::configured(vec!["http://127.0.0.1:47568".parse().unwrap()]).unwrap();
        let local = async |action: &str, body: Value| -> Value {
            let frame = CString::new(
                json!({"path":format!("/local/link/{action}"),"body":body}).to_string(),
            )
            .unwrap();
            let response = desktop_link_request(&relays, &frame).await.unwrap();
            let value: Value = serde_json::from_slice(response.to_bytes()).unwrap();
            assert_eq!(value["status"], 200);
            value["body"].clone()
        };
        let target = local("begin", json!({"platform":"windows"})).await;
        let id = target["endpoint"].as_str().unwrap().parse().unwrap();
        let wire = async |client: &mut Client, path: &str, body: Value| -> Value {
            let json = json!({"path":path,"body":body}).to_string();
            let result =
                tokio::time::timeout(Duration::from_secs(8), client.exchange(id, json.as_bytes()))
                    .await
                    .unwrap()
                    .unwrap();
            serde_json::from_slice(&result).unwrap()
        };
        let mut phone = Client::desktop_link(relays.clone());
        let mut other = Client::new(b"pepper/device/1", relays.clone());
        let approve = "/v1/link/approve";
        let hello = "/v1/link/hello";
        let data = json!({"accountId":"01".repeat(32),"grant":BASE64URL_NOPAD.encode(&[77;32])});
        assert_eq!(
            wire(&mut other, "/local/link/begin", json!({"platform":"macos"})).await["status"],
            400
        );
        assert_eq!(wire(&mut other, approve, data.clone()).await["status"], 400);
        assert_eq!(
            local("poll", target.clone()).await,
            json!({"state":"waiting"})
        );
        let scan = wire(&mut phone, hello, json!({})).await;
        let code = scan["body"]["code"].as_str().unwrap();
        assert_eq!(code.len(), 6);
        assert!(code.bytes().all(|b| b.is_ascii_digit()));
        assert_eq!(scan["body"]["platform"], "windows");
        assert!(scan["body"].get("secret").is_none());
        assert_eq!(
            local("poll", target.clone()).await,
            json!({"state":"scanned","code":code})
        );
        assert_eq!(wire(&mut other, hello, json!({})).await["status"], 409);
        assert_eq!(wire(&mut other, approve, data.clone()).await["status"], 409);
        assert_eq!(wire(&mut phone, approve, data.clone()).await["status"], 200);
        assert_eq!(wire(&mut phone, approve, data.clone()).await["status"], 200);
        let mut different = data.clone();
        different["grant"] = json!(BASE64URL_NOPAD.encode(&[12; 32]));
        assert_eq!(wire(&mut phone, approve, different).await["status"], 409);
        let signed = local("poll", target.clone()).await;
        assert_eq!(signed["state"], "approved");
        assert_eq!(signed["accountId"], data["accountId"]);
        assert_eq!(signed["grant"], data["grant"]);
        let secret = HEXLOWER
            .decode(signed["secret"].as_str().unwrap().as_bytes())
            .unwrap();
        assert_eq!(secret.len(), 32);
        assert_eq!(
            scan["body"]["verifier"],
            HEXLOWER.encode(digest(&SHA256, &secret).as_ref())
        );
        let new = local("begin", json!({"platform":"macos"})).await;
        assert_ne!(target, new);
        assert_eq!(local("poll", target.clone()).await["state"], "expired");
        local("cancel", target).await;
        assert_eq!(local("poll", new.clone()).await["state"], "waiting");
        local("cancel", new.clone()).await;
        assert_eq!(local("poll", new).await["state"], "expired");
    });
}
