use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{ConnectInfo, Path, Query, State};
use axum::http::{HeaderMap, Method, StatusCode, Uri};
use axum::response::Response;
use axum::{Extension, Json};
use keepsake_protocol::wire::{
    AccountKeysRequest, AccountKeysResponse, AddSharedMemberRequest, AttachmentChunksResponse,
    ChangesPage, CreateSharedVaultRequest, DevicesPage, KeePassFileInfoResponse,
    KeePassFileResponse, LoginFinishRequest, LoginFinishResponse, LoginStartRequest,
    LoginStartResponse, PasswordChangeFinishRequest, PasswordChangeStartRequest,
    PasswordChangeStartResponse, PushRequest, PushResponse, PutKeePassFileRequest,
    RegisterFinishRequest, RegisterStartRequest, RegisterStartResponse, RotateSharedVaultRequest,
    RotateSharedVaultResponse, RotateVaultRequest, RotateVaultResponse, SharedVaultsResponse,
    UploadAttachmentChunksRequest, UserPublicKeysResponse, VaultHeader, WebDavEnableResponse,
    WebDavStatusResponse,
};
use keepsake_protocol::{AttachmentId, SessionId, VaultId};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::error::ApiError;
use crate::limits::{LimitKey, network_of};
use crate::{App, accounts, attachments, sharing, vaults, webdav};

type AppState = State<Arc<App>>;

pub(super) fn client_network(app: &App, headers: &HeaderMap, peer: SocketAddr) -> IpAddr {
    let forwarded = app
        .config
        .client_ip_header
        .as_ref()
        .filter(|_| app.config.trusts_proxy(peer.ip()))
        .and_then(|name| headers.get(name)?.to_str().ok()?.parse().ok());
    network_of(forwarded.unwrap_or_else(|| peer.ip()))
}

pub(super) async fn get_health(State(app): AppState) -> (StatusCode, Json<Value>) {
    let answer = app
        .db
        .call(|connection| {
            connection
                .query_row("SELECT 1", [], |_| Ok(()))
                .map_err(ApiError::from)
        })
        .await;
    match answer {
        Ok(()) => (StatusCode::OK, Json(json!({ "status": "ok" }))),
        Err(error) => {
            tracing::error!(%error, "the health check failed");
            (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({ "status": "degraded" })),
            )
        }
    }
}

pub(super) async fn register_start(
    State(app): AppState,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(request): Json<RegisterStartRequest>,
) -> Result<Json<RegisterStartResponse>, ApiError> {
    let from = LimitKey::Register(client_network(&app, &headers, peer));
    app.limits.check(from, app.clock.now_ms())?;
    accounts::start_registration(&app, request).await.map(Json)
}

pub(super) async fn register_finish(
    State(app): AppState,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(request): Json<RegisterFinishRequest>,
) -> Result<StatusCode, ApiError> {
    let from = LimitKey::Register(client_network(&app, &headers, peer));
    app.limits.check(from, app.clock.now_ms())?;
    accounts::finish_registration(&app, request).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn login_start(
    State(app): AppState,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(request): Json<LoginStartRequest>,
) -> Result<Json<LoginStartResponse>, ApiError> {
    let network = client_network(&app, &headers, peer);
    app.limits
        .check(LimitKey::SignIn(network), app.clock.now_ms())?;
    accounts::start_login(&app, request, network)
        .await
        .map(Json)
}

pub(super) async fn login_finish(
    State(app): AppState,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(request): Json<LoginFinishRequest>,
) -> Result<Json<LoginFinishResponse>, ApiError> {
    let network = client_network(&app, &headers, peer);
    app.limits
        .check(LimitKey::SignInFinish(network), app.clock.now_ms())?;
    accounts::finish_login(&app, request, network)
        .await
        .map(Json)
}

pub(super) async fn get_header(
    State(app): AppState,
    Extension(user): Extension<accounts::SignedInUser>,
) -> Result<Json<VaultHeader>, ApiError> {
    app.db
        .call(move |connection| vaults::read_header(connection, user.id))
        .await
        .map(Json)
}

pub(super) async fn put_header(
    State(app): AppState,
    Extension(user): Extension<accounts::SignedInUser>,
    Json(header): Json<VaultHeader>,
) -> Result<StatusCode, ApiError> {
    app.db
        .call(move |connection| vaults::write_header(connection, user.id, &header))
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Deserialize)]
pub(super) struct ChangesQuery {
    #[serde(default)]
    cursor: u64,
}

pub(super) async fn get_changes(
    State(app): AppState,
    Extension(user): Extension<accounts::SignedInUser>,
    Query(query): Query<ChangesQuery>,
) -> Result<Json<ChangesPage>, ApiError> {
    app.db
        .call(move |connection| vaults::read_changes(connection, user.id, query.cursor))
        .await
        .map(Json)
}

pub(super) async fn put_items(
    State(app): AppState,
    Extension(user): Extension<accounts::SignedInUser>,
    Json(request): Json<PushRequest>,
) -> Result<Json<PushResponse>, ApiError> {
    app.db
        .call(move |connection| vaults::push_items(connection, user.id, &request.items))
        .await
        .map(Json)
}

pub(super) async fn get_devices(
    State(app): AppState,
    Extension(user): Extension<accounts::SignedInUser>,
) -> Result<Json<DevicesPage>, ApiError> {
    let now_ms = app.clock.now_ms();
    let items = app
        .db
        .call(move |connection| accounts::list_devices(connection, user.id, user.session, now_ms))
        .await?;
    Ok(Json(DevicesPage { items }))
}

#[derive(Debug, Deserialize)]
pub(super) struct AttachmentChunksQuery {
    #[serde(default)]
    start: u32,
    #[serde(default = "default_chunk_count")]
    count: usize,
}

const fn default_chunk_count() -> usize {
    16
}

pub(super) async fn put_attachment_chunks(
    State(app): AppState,
    Extension(user): Extension<accounts::SignedInUser>,
    Path(id): Path<AttachmentId>,
    Json(request): Json<UploadAttachmentChunksRequest>,
) -> Result<StatusCode, ApiError> {
    attachments::upload_chunks(&app, user.id, id, request).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn get_attachment_chunks(
    State(app): AppState,
    Extension(user): Extension<accounts::SignedInUser>,
    Path(id): Path<AttachmentId>,
    Query(query): Query<AttachmentChunksQuery>,
) -> Result<Json<AttachmentChunksResponse>, ApiError> {
    attachments::read_chunks(&app, user.id, id, query.start, query.count)
        .await
        .map(Json)
}

pub(super) async fn delete_attachment(
    State(app): AppState,
    Extension(user): Extension<accounts::SignedInUser>,
    Path(id): Path<AttachmentId>,
) -> Result<StatusCode, ApiError> {
    attachments::delete_attachment(&app, user.id, id).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn get_account_keys(
    State(app): AppState,
    Extension(user): Extension<accounts::SignedInUser>,
) -> Result<Json<AccountKeysResponse>, ApiError> {
    app.db
        .call(move |connection| sharing::read_account_keys(connection, user.id))
        .await
        .map(Json)
}

pub(super) async fn put_account_keys(
    State(app): AppState,
    Extension(user): Extension<accounts::SignedInUser>,
    Json(request): Json<AccountKeysRequest>,
) -> Result<StatusCode, ApiError> {
    let now_ms = app.clock.now_ms();
    app.db
        .call(move |connection| sharing::write_account_keys(connection, user.id, &request, now_ms))
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn get_user_keys(
    State(app): AppState,
    Extension(_user): Extension<accounts::SignedInUser>,
    Path(username): Path<String>,
) -> Result<Json<UserPublicKeysResponse>, ApiError> {
    app.db
        .call(move |connection| sharing::read_user_public_keys(connection, &username))
        .await
        .map(Json)
}

pub(super) async fn list_shared_vaults(
    State(app): AppState,
    Extension(user): Extension<accounts::SignedInUser>,
) -> Result<Json<SharedVaultsResponse>, ApiError> {
    app.db
        .call(move |connection| sharing::list_shared_vaults(connection, user.id))
        .await
        .map(Json)
}

pub(super) async fn create_shared_vault(
    State(app): AppState,
    Extension(user): Extension<accounts::SignedInUser>,
    Json(request): Json<CreateSharedVaultRequest>,
) -> Result<StatusCode, ApiError> {
    let now_ms = app.clock.now_ms();
    app.db
        .call(move |connection| sharing::create_shared_vault(connection, user.id, &request, now_ms))
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn delete_shared_vault(
    State(app): AppState,
    Extension(user): Extension<accounts::SignedInUser>,
    Path(id): Path<VaultId>,
) -> Result<StatusCode, ApiError> {
    app.db
        .call(move |connection| sharing::leave_or_delete_shared_vault(connection, user.id, id))
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn get_shared_changes(
    State(app): AppState,
    Extension(user): Extension<accounts::SignedInUser>,
    Path(id): Path<VaultId>,
    Query(query): Query<ChangesQuery>,
) -> Result<Json<ChangesPage>, ApiError> {
    app.db
        .call(move |connection| sharing::read_shared_changes(connection, user.id, id, query.cursor))
        .await
        .map(Json)
}

pub(super) async fn put_shared_items(
    State(app): AppState,
    Extension(user): Extension<accounts::SignedInUser>,
    Path(id): Path<VaultId>,
    Json(request): Json<PushRequest>,
) -> Result<Json<PushResponse>, ApiError> {
    app.db
        .call(move |connection| sharing::push_shared_items(connection, user.id, id, &request.items))
        .await
        .map(Json)
}

pub(super) async fn add_shared_member(
    State(app): AppState,
    Extension(user): Extension<accounts::SignedInUser>,
    Path(id): Path<VaultId>,
    Json(request): Json<AddSharedMemberRequest>,
) -> Result<StatusCode, ApiError> {
    let now_ms = app.clock.now_ms();
    app.db
        .call(move |connection| {
            sharing::add_shared_member(connection, user.id, id, &request, now_ms)
        })
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn rotate_shared_vault(
    State(app): AppState,
    Extension(user): Extension<accounts::SignedInUser>,
    Path(id): Path<VaultId>,
    Json(request): Json<RotateSharedVaultRequest>,
) -> Result<Json<RotateSharedVaultResponse>, ApiError> {
    let now_ms = app.clock.now_ms();
    app.db
        .call(move |connection| {
            sharing::rotate_shared_vault(connection, user.id, id, &request, now_ms)
        })
        .await
        .map(Json)
}

pub(super) async fn get_webdav_status(
    State(app): AppState,
    Extension(user): Extension<accounts::SignedInUser>,
) -> Result<Json<WebDavStatusResponse>, ApiError> {
    app.db
        .call(move |connection| webdav::status(connection, user.id))
        .await
        .map(Json)
}

pub(super) async fn enable_webdav(
    State(app): AppState,
    Extension(user): Extension<accounts::SignedInUser>,
) -> Result<Json<WebDavEnableResponse>, ApiError> {
    webdav::enable(&app, user.id).await.map(Json)
}

pub(super) async fn disable_webdav(
    State(app): AppState,
    Extension(user): Extension<accounts::SignedInUser>,
) -> Result<StatusCode, ApiError> {
    app.db
        .call(move |connection| webdav::disable(connection, user.id))
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn put_keepass_file(
    State(app): AppState,
    Extension(user): Extension<accounts::SignedInUser>,
    Json(request): Json<PutKeePassFileRequest>,
) -> Result<Json<KeePassFileInfoResponse>, ApiError> {
    webdav::put_file(&app, user.id, request).await.map(Json)
}

pub(super) async fn get_keepass_file(
    State(app): AppState,
    Extension(user): Extension<accounts::SignedInUser>,
) -> Result<Json<KeePassFileResponse>, ApiError> {
    webdav::get_file(&app, user.id).await.map(Json)
}

pub(super) async fn webdav_endpoint(
    State(app): AppState,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, ApiError> {
    let network = client_network(&app, &headers, peer);
    webdav::handle_webdav(&app, network, &method, uri.path(), &headers, body).await
}

pub(super) async fn delete_device(
    State(app): AppState,
    Extension(user): Extension<accounts::SignedInUser>,
    Path(device): Path<SessionId>,
) -> Result<StatusCode, ApiError> {
    app.db
        .call(move |connection| accounts::sign_out(connection, user.id, device))
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn password_change_start(
    State(app): AppState,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Extension(user): Extension<accounts::SignedInUser>,
    Json(request): Json<PasswordChangeStartRequest>,
) -> Result<Json<PasswordChangeStartResponse>, ApiError> {
    let network = client_network(&app, &headers, peer);
    app.limits
        .check(LimitKey::SignIn(network), app.clock.now_ms())?;
    accounts::start_password_change(&app, user, request)
        .await
        .map(Json)
}

pub(super) async fn password_change_finish(
    State(app): AppState,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Extension(user): Extension<accounts::SignedInUser>,
    Json(request): Json<PasswordChangeFinishRequest>,
) -> Result<StatusCode, ApiError> {
    let network = client_network(&app, &headers, peer);
    app.limits
        .check(LimitKey::SignInFinish(network), app.clock.now_ms())?;
    accounts::finish_password_change(&app, user, request).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn rotate_vault(
    State(app): AppState,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Extension(user): Extension<accounts::SignedInUser>,
    Json(request): Json<RotateVaultRequest>,
) -> Result<Json<RotateVaultResponse>, ApiError> {
    let next_sign_in = if let Some(password_change) = &request.password_change {
        let network = client_network(&app, &headers, peer);
        app.limits
            .check(LimitKey::SignInFinish(network), app.clock.now_ms())?;
        Some(accounts::verify_password_change(
            &app,
            user,
            password_change,
        )?)
    } else {
        None
    };
    app.db
        .call(move |connection| {
            vaults::rotate_vault(
                connection,
                user.id,
                user.session,
                &request,
                next_sign_in.as_deref(),
            )
        })
        .await
        .map(Json)
}
