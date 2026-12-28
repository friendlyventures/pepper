//! Private setup HTTP service. The device API and Iroh never route here.
//! Only initial setup and the owner console expose the registration link.
use crate::{device, store::Shared};
use anyhow::{Result, ensure};
use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Request, State},
    http::{HeaderMap, Method, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use qrcode::{QrCode, render::svg};
use serde_json::Value;
use std::{
    net::{Ipv4Addr, SocketAddr},
    path::{Path, PathBuf},
};

fn qr_svg(link: &str) -> Result<String, StatusCode> {
    let image = QrCode::new(link)
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
        .render::<svg::Color>()
        .quiet_zone(true)
        .build();
    Ok(image
        .split_once("?>")
        .map_or(image.as_str(), |(_, svg)| svg)
        .trim_start()
        .to_owned())
}

pub(crate) fn qr(mut payload: Value, claimed: bool) -> Result<Response, StatusCode> {
    let id = payload["id"]
        .as_str()
        .ok_or(StatusCode::INTERNAL_SERVER_ERROR)?;
    let sign_in = format!("https://peppermessenger.com/connect#node={id}");
    // Keep the registration QR paired with its code for existing setup clients.
    // Returning members always use the home endpoint, never an invitation.
    let primary = if let Some(code) = payload["code"].as_str() {
        let invite = format!("https://peppermessenger.com/invite#node={id}&invite={code}");
        if claimed {
            payload["signInQr"] = qr_svg(&sign_in)?.into();
        }
        invite
    } else {
        sign_in
    };
    payload["qr"] = qr_svg(&primary)?.into();
    Ok(Json(payload).into_response())
}

fn single<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    let mut iter = headers.get_all(name).iter();
    let value = iter.next()?.to_str().ok()?;
    iter.next().is_none().then_some(value)
}

// A browser can reach a loopback listener through a hostname whose DNS answer
// changes to 127.0.0.1. Do not return its reusable registration link under
// that hostname, even when Host and Origin agree. Private reverse proxies use
// the separate Unix socket and keep their own chosen HTTPS hostname.
async fn direct_loopback_host(request: Request, next: Next) -> Result<Response, StatusCode> {
    let host = single(request.headers(), "host").ok_or(StatusCode::FORBIDDEN)?;
    let (name, port) = host
        .split_once(':')
        .map_or((host, None), |(name, port)| (name, Some(port)));
    if !(name == "127.0.0.1" || name.eq_ignore_ascii_case("localhost"))
        || port.is_some_and(|p| p.is_empty() || p.len() > 5 || p.parse::<u16>().is_err())
    {
        return Err(StatusCode::FORBIDDEN);
    }
    Ok(next.run(request).await)
}

async fn node(State(db): State<Shared>, _empty: Bytes) -> Result<Response, StatusCode> {
    let (info, claimed) = db
        .run(|s| Ok((s.setup_info(), s.has_passkey()? || s.is_deleted()?)))
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    if claimed {
        // Never publish the reusable registration secret on the shared listener.
        return qr(
            serde_json::json!({"id":info["id"],"password":info["password"]}),
            true,
        );
    }
    qr(info, false)
}

// This is a browser CSRF check, not authentication. The operator controls
// access to this port. Accept the browser's actual mapped port and scheme.
async fn same_origin(request: Request, next: Next) -> Result<Response, StatusCode> {
    let headers = request.headers();
    let host = single(headers, "host").ok_or(StatusCode::FORBIDDEN)?;
    if request.uri().authority().is_some() || request.uri().query().is_some() {
        return Err(StatusCode::FORBIDDEN);
    }
    if request.method() == Method::POST && single(headers, "x-pepper-setup") != Some("1") {
        return Err(StatusCode::FORBIDDEN);
    }
    if request.method() == Method::POST || headers.contains_key(header::ORIGIN) {
        let origin = single(headers, "origin").ok_or(StatusCode::FORBIDDEN)?;
        if origin != format!("https://{host}") && origin != format!("http://{host}") {
            return Err(StatusCode::FORBIDDEN);
        }
        if headers
            .get_all("sec-fetch-site")
            .iter()
            .any(|v| v != "same-origin" && v != "none")
        {
            return Err(StatusCode::FORBIDDEN);
        }
    }
    Ok(next.run(request).await)
}

fn router(db: Shared, root: &Path) -> Result<Router> {
    let mut app = Router::new().route("/node", post(node));
    for (url, file, mime) in [
        ("/", "index.html", "text/html; charset=utf-8"),
        ("/admin", "admin.html", "text/html; charset=utf-8"),
        ("/admin.css", "admin.css", "text/css; charset=utf-8"),
        ("/admin.js", "admin.js", "text/javascript; charset=utf-8"),
        ("/mark.svg", "mark.svg", "image/svg+xml"),
        ("/wordmark.svg", "wordmark.svg", "image/svg+xml"),
        ("/style.css", "style.css", "text/css; charset=utf-8"),
        ("/app.js", "app.js", "text/javascript; charset=utf-8"),
    ] {
        let bytes = Bytes::from(std::fs::read(root.join(file))?);
        app = app.route(
            url,
            get(move || async move { ([(header::CONTENT_TYPE, mime)], bytes) }),
        );
    }
    Ok(app
        .layer(DefaultBodyLimit::max(0))
        .merge(crate::bot_admin::routes())
        .layer(middleware::from_fn(same_origin))
        .layer(middleware::map_response(device::protect))
        .with_state(db))
}

pub async fn prepare(
    db: Shared,
    bind: Option<SocketAddr>,
    socket: Option<PathBuf>,
    root: &Path,
) -> Result<std::pin::Pin<Box<dyn Future<Output = Result<()>> + Send>>> {
    if let Some(path) = socket {
        let app = router(db, root)?.layer(middleware::from_fn(crate::runtime::admit_http));
        let (listener, _guard) = crate::proxy::bind(path).await?;
        return Ok(Box::pin(async move {
            let _guard = _guard;
            axum::serve(listener, app).await?;
            Ok(())
        }));
    }
    let Some(addr) = bind else {
        return Ok(Box::pin(std::future::pending()));
    };
    ensure!(
        addr.ip() == Ipv4Addr::LOCALHOST || addr.ip() == Ipv4Addr::UNSPECIFIED,
        "setup UI requires 127.0.0.1 or 0.0.0.0 inside Docker"
    );
    let app = router(db, root)?
        .layer(middleware::from_fn(direct_loopback_host))
        .layer(middleware::from_fn(crate::runtime::admit_http));
    let listener = tokio::net::TcpListener::bind(addr).await?;
    if addr.port() == 0 {
        eprintln!("Setup UI listening at http://{}", listener.local_addr()?);
    }
    Ok(Box::pin(async move {
        axum::serve(listener, app).await?;
        Ok(())
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Store;
    use axum::body::{Body, to_bytes};
    use serde_json::Value;
    use tower::ServiceExt;

    #[tokio::test]
    async fn returning_members_get_the_same_sign_in_qr_with_or_without_registration() -> Result<()>
    {
        let open = serde_json::json!({"id":"home","code":"private"});
        let decode = async |payload, claimed| -> Result<Value> {
            let response = qr(payload, claimed).unwrap();
            Ok(serde_json::from_slice(
                &to_bytes(response.into_body(), 131072).await?,
            )?)
        };
        let first = decode(open.clone(), false).await?;
        assert!(first.get("signInQr").is_none());
        let claimed = decode(open, true).await?;
        let closed = decode(serde_json::json!({"id":"home"}), true).await?;
        assert_eq!(first["qr"], claimed["qr"]);
        assert_ne!(claimed["signInQr"], claimed["qr"]);
        assert_eq!(claimed["signInQr"], closed["qr"]);
        assert_eq!(
            closed["qr"],
            qr_svg("https://peppermessenger.com/connect#node=home").unwrap()
        );
        Ok(())
    }

    #[tokio::test]
    async fn bot_admin_console_login_is_scoped_single_use_and_revocable() -> Result<()> {
        use crate::bots;
        use serde_json::json;
        let root = tempfile::tempdir()?;
        let data = root.path().join("node");
        let store = Store::open(&data, Some("Owner"))?;
        let hub = bots::Hub::open(&data, store.account.id, "Owner", vec![])?;
        let db = Shared::new(store);
        hub.attach(&db).await?;
        assert!(bots::issue_code(&data).is_err());
        // This fixture stands for a claimed account, without a real passkey.
        rusqlite::Connection::open(data.join("node.sqlite"))?
            .execute("INSERT INTO passkey VALUES(1,x'01')", [])?;
        let code = bots::issue_code(&data)?;
        let app = router(db, &Path::new(env!("CARGO_MANIFEST_DIR")).join("../setup"))?;
        let post = |path: &str, origin: &str, cookie: &str, body: Value| {
            let req = axum::http::Request::post(path)
                .header(header::HOST, origin.split_once("://").unwrap().1)
                .header(header::ORIGIN, origin)
                .header(header::CONTENT_TYPE, "application/json")
                .header(header::COOKIE, cookie)
                .header("x-pepper-setup", "1")
                .body(Body::from(body.to_string()))
                .unwrap();
            app.clone().oneshot(req)
        };
        let origin = "https://node.example";
        let login = json!({"code":code});
        assert_eq!(
            post("/admin/login", "http://node.example", "", login.clone())
                .await?
                .status(),
            403
        );
        assert_eq!(
            post("/admin/list", origin, "", json!({})).await?.status(),
            401
        );
        let res = post("/admin/login", origin, "", login.clone()).await?;
        assert_eq!(res.status(), 200);
        let cookie = res.headers()[header::SET_COOKIE].to_str()?;
        assert!(
            cookie.contains("Secure")
                && cookie.contains("HttpOnly")
                && cookie.contains("SameSite=Strict")
        );
        let cookie = cookie.split(';').next().unwrap();
        let query = json!({"action":"status"});
        assert_eq!(
            post("/admin/updates", origin, "", query.clone())
                .await?
                .status(),
            401
        );
        assert_eq!(
            post(
                "/admin/updates",
                "https://other.example",
                cookie,
                query.clone()
            )
            .await?
            .status(),
            401
        );
        assert_eq!(
            post("/admin/updates", origin, cookie, query.clone())
                .await?
                .status(),
            200
        );
        assert_eq!(
            post(
                "/admin/updates",
                origin,
                cookie,
                json!({"action":"configure","automatic":true,"hour":25})
            )
            .await?
            .status(),
            400
        );
        assert_eq!(post("/admin/login", origin, "", login).await?.status(), 401);
        assert_eq!(
            post("/admin/list", "https://other.example", cookie, json!({}))
                .await?
                .status(),
            401
        );
        let res = post("/admin/list", origin, cookie, json!({})).await?;
        assert_eq!(res.status(), 200);
        assert_eq!(res.headers()[header::CACHE_CONTROL], "no-store");
        assert_eq!(
            post("/admin/logout", origin, cookie, json!({}))
                .await?
                .status(),
            200
        );
        assert_eq!(
            post("/admin/updates", origin, cookie, query)
                .await?
                .status(),
            401
        );
        assert_eq!(
            post("/admin/list", origin, cookie, json!({}))
                .await?
                .status(),
            401
        );
        Ok(())
    }

    #[tokio::test]
    async fn private_qr_requires_same_origin_and_is_never_cached() -> Result<()> {
        let root = tempfile::tempdir()?;
        let data = root.path().join("node");
        let store = Store::open(&data, Some("Shayne"))?;
        let app = router(
            Shared::new(store),
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../setup")
                .as_path(),
        )?;
        let create = || {
            axum::http::Request::post("/node")
                .header("host", "node.example:8181")
                .header("origin", "https://node.example:8181")
                .header("x-pepper-setup", "1")
                .body(Body::empty())
                .unwrap()
        };
        for (header, value) in [
            ("host", "other.example"),
            ("origin", "https://other.example"),
            ("sec-fetch-site", "cross-site"),
            ("x-pepper-setup", ""),
        ] {
            let mut req = create();
            req.headers_mut().insert(header, value.parse()?);
            assert_eq!(app.clone().oneshot(req).await?.status(), 403);
        }
        let mut duplicate = create();
        duplicate
            .headers_mut()
            .append("origin", "https://other.example".parse()?);
        assert_eq!(app.clone().oneshot(duplicate).await?.status(), 403);
        let response = app.oneshot(create()).await?;
        assert_eq!(response.status(), 200);
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        let json: Value = serde_json::from_slice(&to_bytes(response.into_body(), 131072).await?)?;
        assert!(json["qr"].as_str().unwrap().starts_with("<svg "));
        Ok(())
    }

    #[tokio::test]
    async fn direct_setup_rejects_rebound_host_even_when_origin_matches() -> Result<()> {
        let root = tempfile::tempdir()?;
        let store = Store::open(&root.path().join("node"), Some("Owner"))?;
        let app = router(
            Shared::new(store),
            &Path::new(env!("CARGO_MANIFEST_DIR")).join("../setup"),
        )?
        .layer(middleware::from_fn(direct_loopback_host));
        for host in [
            "attacker.example:8782",
            "127.0.0.1.attacker.example:8782",
            "0.0.0.0:8782",
        ] {
            let get = axum::http::Request::get("/")
                .header(header::HOST, host)
                .body(Body::empty())?;
            assert_eq!(app.clone().oneshot(get).await?.status(), 403);
            let post = axum::http::Request::post("/node")
                .header(header::HOST, host)
                .header(header::ORIGIN, format!("http://{host}"))
                .header("x-pepper-setup", "1")
                .body(Body::empty())?;
            assert_eq!(app.clone().oneshot(post).await?.status(), 403);
        }
        for host in ["127.0.0.1:8782", "localhost:8782"] {
            let post = axum::http::Request::post("/node")
                .header(header::HOST, host)
                .header(header::ORIGIN, format!("http://{host}"))
                .header("x-pepper-setup", "1")
                .body(Body::empty())?;
            assert_eq!(app.clone().oneshot(post).await?.status(), 200);
        }
        Ok(())
    }
}
