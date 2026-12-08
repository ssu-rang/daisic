use axum::{
    Router,
    body::{Body, Bytes},
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::post,
};
use std::time::Duration;
use tower_http::services::ServeFile;

#[derive(Clone)]
struct LocalConnection {
    client: reqwest::Client,
    host: String,
    origin: String,
}

pub fn routes(port: u16) -> Result<Router, reqwest::Error> {
    let host = if port == 80 {
        "127.0.0.1".to_owned()
    } else {
        format!("127.0.0.1:{port}")
    };
    let state = LocalConnection {
        origin: format!("http://{host}"),
        host,
        client: reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .build()?,
    };
    Ok(Router::new()
        .route_service("/auth/callback", ServeFile::new("dist/index.html"))
        .route("/api/chatgpt/{operation}", post(forward))
        .layer(DefaultBodyLimit::max(262144))
        .with_state(state))
}

async fn forward(
    State(local): State<LocalConnection>,
    Path(operation): Path<String>,
    headers: HeaderMap,
    payload: Bytes,
) -> Result<Response, StatusCode> {
    if headers.get(header::HOST).and_then(|v| v.to_str().ok()) != Some(&local.host)
        || headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) != Some(&local.origin)
    {
        return Err(StatusCode::FORBIDDEN);
    }
    let request = match operation.as_str() {
        "status" => return Ok(StatusCode::NO_CONTENT.into_response()),
        "jwks" => local
            .client
            .get("https://auth.openai.com/.well-known/jwks.json"),
        "token" | "revoke" => {
            let url = if operation == "token" {
                "https://auth.openai.com/api/accounts/oauth/token"
            } else {
                "https://auth.openai.com/api/accounts/oauth/revoke"
            };
            local
                .client
                .post(url)
                .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
                .body(payload)
        }
        "models" | "responses" => {
            let auth = headers
                .get(header::AUTHORIZATION)
                .cloned()
                .ok_or(StatusCode::UNAUTHORIZED)?;
            let request = if operation == "models" {
                local.client.get("https://api.openai.com/v1/models")
            } else {
                local
                    .client
                    .post("https://api.openai.com/v1/responses")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header(header::ACCEPT, "text/event-stream")
                    .body(payload)
            };
            request.header(header::AUTHORIZATION, auth)
        }
        _ => return Err(StatusCode::NOT_FOUND),
    };
    let request = if operation == "responses" {
        request
    } else {
        request.timeout(Duration::from_secs(100))
    };
    let upstream = request.send().await.map_err(|_| StatusCode::BAD_GATEWAY)?;
    let content_type = upstream
        .headers()
        .get(header::CONTENT_TYPE)
        .cloned()
        .unwrap_or_else(|| header::HeaderValue::from_static("application/octet-stream"));
    // Serve upstream payloads as data, never as documents on the studio origin.
    let content_type = match content_type.to_str().unwrap_or("").split(';').next() {
        Some("application/json") => "application/json",
        Some("text/event-stream") => "text/event-stream",
        _ => "application/octet-stream",
    };
    Ok((
        upstream.status(),
        [
            (header::CONTENT_TYPE, content_type),
            (header::CACHE_CONTROL, "no-store"),
        ],
        Body::from_stream(upstream.bytes_stream()),
    )
        .into_response())
}
