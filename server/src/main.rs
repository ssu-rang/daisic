mod chatgpt;
mod render;
mod synth;
use axum::{
    Router,
    extract::{Request, State},
    http::{HeaderName, HeaderValue, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
};
use tower_http::{services::ServeDir, set_header::SetResponseHeaderLayer};

/// connect-src allows any HTTPS origin because Compatible providers are user-chosen.
const CSP: &str = "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; \
img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' https:; \
object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/// On a loopback listener, API calls must name a loopback host. This rejects
/// pages that reach the host through DNS rebinding.
async fn loopback_host(State(loopback): State<bool>, req: Request, next: Next) -> Response {
    if loopback {
        let host = req
            .headers()
            .get(header::HOST)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        let name = match host.strip_prefix('[') {
            Some(rest) => rest.split(']').next().unwrap_or(""),
            None => host.split(':').next().unwrap_or(""),
        };
        if !matches!(name, "localhost" | "127.0.0.1" | "::1") {
            return (StatusCode::FORBIDDEN, "Unexpected host").into_response();
        }
    }
    next.run(req).await
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    std::fs::metadata("dist/index.html")?;
    let port = std::env::var("PORT").unwrap_or_else(|_| "8080".into());
    let host = std::env::var("HOST").unwrap_or_else(|_| "127.0.0.1".into());
    let listener = tokio::net::TcpListener::bind(format!("{host}:{port}")).await?;
    let address = listener.local_addr()?;
    let loopback = address.ip().is_loopback();
    let binary = match std::env::var_os("DAISIC_RUSTEL") {
        None => None,
        Some(path) => {
            let binary = std::fs::canonicalize(path)?;
            let probe = std::process::Command::new(&binary)
                .arg("--version")
                .output()?;
            if !probe.status.success()
                || String::from_utf8_lossy(&probe.stdout).trim() != "rustel 0.1.13"
            {
                return Err("Expected Rustel 0.1.13".into());
            }
            Some(binary)
        }
    };
    let app = Router::new()
        .route("/api/native", axum::routing::get(render::capabilities))
        .route("/api/render", axum::routing::post(render::export))
        .layer(axum::extract::DefaultBodyLimit::max(4 * 1024 * 1024))
        .route_layer(middleware::from_fn_with_state(loopback, loopback_host))
        .with_state(render::Engine {
            binary,
            slots: std::sync::Arc::new(tokio::sync::Semaphore::new(1)),
        });
    let app = if address.ip() == std::net::Ipv4Addr::LOCALHOST {
        app.merge(chatgpt::routes(address.port())?)
    } else {
        app
    };
    let app = app
        .fallback_service(ServeDir::new("dist"))
        .layer(SetResponseHeaderLayer::overriding(
            HeaderName::from_static("referrer-policy"),
            HeaderValue::from_static("no-referrer"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            HeaderName::from_static("x-content-type-options"),
            HeaderValue::from_static("nosniff"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static(CSP),
        ));
    axum::serve(listener, app).await?;
    Ok(())
}
