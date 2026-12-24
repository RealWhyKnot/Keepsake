use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::Json;
use axum::body::{Body, to_bytes};
use axum::extract::{ConnectInfo, MatchedPath, Request, State};
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use keepsake_protocol::wire::{LARGEST_REQUEST_BYTES, Problem};
use keepsake_protocol::{RequestParts, SessionId};

use super::handlers::client_network;
use crate::App;
use crate::accounts::find_signer;
use crate::error::{ApiError, Failure};
use crate::limits::LimitKey;
use crate::webdav::WebDavRaw;

const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const REQUEST_ID: HeaderName = HeaderName::from_static("x-request-id");
const LONGEST_REQUEST_ID: usize = 64;

const SAFETY_HEADERS: [(HeaderName, HeaderValue); 10] = [
    (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
    (
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    ),
    (
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    ),
    (
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("default-src 'none'; frame-ancestors 'none'"),
    ),
    (
        header::STRICT_TRANSPORT_SECURITY,
        HeaderValue::from_static("max-age=31536000; includeSubDomains"),
    ),
    (header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY")),
    (
        HeaderName::from_static("cross-origin-resource-policy"),
        HeaderValue::from_static("same-origin"),
    ),
    (
        HeaderName::from_static("permissions-policy"),
        HeaderValue::from_static("()"),
    ),
    (
        HeaderName::from_static("x-permitted-cross-domain-policies"),
        HeaderValue::from_static("none"),
    ),
    (
        HeaderName::from_static("x-robots-tag"),
        HeaderValue::from_static("noindex, nofollow, noarchive"),
    ),
];

pub(super) async fn require_signature(
    State(app): State<Arc<App>>,
    request: Request,
    next: Next,
) -> Result<Response, ApiError> {
    let (mut parts, body) = request.into_parts();
    if let Some(ConnectInfo(peer)) = parts.extensions.get::<ConnectInfo<SocketAddr>>().copied() {
        let network = client_network(&app, &parts.headers, peer);
        app.limits
            .check(LimitKey::Signed(network), app.clock.now_ms())?;
    }
    let authorization = parts
        .headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok());
    let signer = find_signer(&app, authorization).await?;
    let body = to_bytes(body, LARGEST_REQUEST_BYTES)
        .await
        .or(Err(ApiError::TooLarge))?;
    let path_and_query = parts
        .uri
        .path_and_query()
        .map_or("/", |target| target.as_str());
    let signed_parts = RequestParts {
        method: parts.method.as_str(),
        path_and_query,
        body: &body,
    };
    let user = signer.check(&app, &signed_parts).await?;
    parts.extensions.insert(user);
    Ok(next.run(Request::from_parts(parts, Body::from(body))).await)
}

pub(super) async fn finish_response(
    State(app): State<Arc<App>>,
    request: Request,
    next: Next,
) -> Response {
    let started = Instant::now();
    let request_id = request_id(request.headers());
    let method = request.method().clone();
    let route = request
        .extensions()
        .get::<MatchedPath>()
        .map_or_else(|| "unmatched".to_owned(), |path| path.as_str().to_owned());
    let mut response = if let Ok(_permit) = Arc::clone(&app.in_flight).try_acquire_owned() {
        tokio::time::timeout(REQUEST_TIMEOUT, next.run(request))
            .await
            .unwrap_or_else(|_| ApiError::TimedOut.into_response())
    } else {
        ApiError::TooMany {
            retry_after_secs: 5,
        }
        .into_response()
    };
    if let Some(problem) = problem_for(&mut response, &request_id) {
        response = problem;
    }
    let headers = response.headers_mut();
    headers.extend(SAFETY_HEADERS);
    if let Ok(value) = HeaderValue::from_str(&request_id) {
        headers.insert(REQUEST_ID, value);
    }
    tracing::debug!(
        %method,
        route,
        status = response.status().as_u16(),
        elapsed_ms = started.elapsed().as_millis(),
        request_id,
        "request finished"
    );
    response
}

fn problem_for(response: &mut Response, request_id: &str) -> Option<Response> {
    if response.extensions().get::<WebDavRaw>().is_some() {
        return None;
    }
    let status = response.status();
    let failure = response.extensions_mut().remove::<Failure>().or_else(|| {
        (status.is_client_error() || status.is_server_error()).then(|| rejected(status))
    })?;
    let problem = Problem {
        kind: format!("urn:keepsake:{}", failure.slug),
        title: failure
            .status
            .canonical_reason()
            .unwrap_or("Error")
            .to_owned(),
        status: failure.status.as_u16(),
        detail: failure.detail,
        field: failure.field.map(str::to_owned),
        request_id: request_id.to_owned(),
    };
    let mut response = (failure.status, Json(problem)).into_response();
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/problem+json"),
    );
    if let Some(seconds) = failure.retry_after_secs {
        headers.insert(header::RETRY_AFTER, HeaderValue::from(seconds));
    }
    Some(response)
}

fn rejected(status: StatusCode) -> Failure {
    Failure {
        status,
        slug: "invalid",
        detail: "That request couldn't be read.".to_owned(),
        field: None,
        retry_after_secs: None,
    }
}

fn request_id(headers: &HeaderMap) -> String {
    headers
        .get(REQUEST_ID)
        .and_then(|value| value.to_str().ok())
        .filter(|id| {
            (1..=LONGEST_REQUEST_ID).contains(&id.len())
                && id
                    .bytes()
                    .all(|letter| letter.is_ascii_alphanumeric() || letter == b'-')
        })
        .map_or_else(|| SessionId::random().to_string(), str::to_owned)
}
