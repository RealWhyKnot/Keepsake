mod handlers;
mod layers;

use std::sync::Arc;

use axum::Router;
use axum::extract::DefaultBodyLimit;
use axum::middleware::from_fn_with_state;
use axum::routing::{delete, get, post};
use keepsake_protocol::wire::LARGEST_REQUEST_BYTES;

use crate::App;
use crate::error::ApiError;

const LARGEST_SIGN_IN_BYTES: usize = 8_192;

pub(crate) fn router(app: Arc<App>) -> Router {
    let signed = Router::new()
        .route(
            "/api/v1/vault",
            get(handlers::get_header).put(handlers::put_header),
        )
        .route(
            "/api/v1/vault/items",
            get(handlers::get_changes).put(handlers::put_items),
        )
        .route("/api/v1/vault/rotate", post(handlers::rotate_vault))
        .route(
            "/api/v1/vault/attachments/{id}/chunks",
            get(handlers::get_attachment_chunks).put(handlers::put_attachment_chunks),
        )
        .route(
            "/api/v1/vault/attachments/{id}",
            delete(handlers::delete_attachment),
        )
        .route(
            "/api/v1/account/password/start",
            post(handlers::password_change_start),
        )
        .route(
            "/api/v1/account/password/finish",
            post(handlers::password_change_finish),
        )
        .route("/api/v1/devices", get(handlers::get_devices))
        .route("/api/v1/devices/{id}", delete(handlers::delete_device))
        .route_layer(from_fn_with_state(
            Arc::clone(&app),
            layers::require_signature,
        ))
        .layer(DefaultBodyLimit::max(LARGEST_REQUEST_BYTES));
    let public = Router::new()
        .route("/health", get(handlers::get_health))
        .route("/api/v1/register/start", post(handlers::register_start))
        .route("/api/v1/register/finish", post(handlers::register_finish))
        .route("/api/v1/login/start", post(handlers::login_start))
        .route("/api/v1/login/finish", post(handlers::login_finish))
        .layer(DefaultBodyLimit::max(LARGEST_SIGN_IN_BYTES));
    signed
        .merge(public)
        .fallback(async || ApiError::NotFound)
        .layer(from_fn_with_state(
            Arc::clone(&app),
            layers::finish_response,
        ))
        .with_state(app)
}
