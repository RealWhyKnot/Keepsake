use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use argon2::{Algorithm, Argon2, Params, Version};
use axum::body::{Body, Bytes};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use data_encoding::BASE32_NOPAD;
use keepsake_protocol::wire::{
    KeePassFileInfoResponse, KeePassFileResponse, PutKeePassFileRequest, WebDavEnableResponse,
    WebDavStatusResponse,
};
use keepsake_protocol::{Blob, random_bytes};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use sha2::{Digest, Sha256};
use tokio::sync::Mutex;
use zeroize::Zeroizing;

use crate::App;
use crate::db::{prepare_folder, restrict_file};
use crate::error::ApiError;

pub(crate) const LARGEST_KDBX_BYTES: usize = 52_428_800;
const WEBDAV_PATH: &str = "/webdav/vault.kdbx";
const KDBX_MAGIC: [u8; 4] = [0x03, 0xd9, 0xa2, 0x9a];
const HASH_MEMORY_KIB: u32 = 19_456;
const HASH_PASSES: u32 = 2;
const HASH_LANES: u32 = 1;
const DUMMY_SALT: [u8; 16] = *b"keepsake-webdav!";

#[derive(Clone, Copy)]
pub(crate) struct WebDavRaw;

#[derive(Default)]
pub(crate) struct KeePassLock(Mutex<()>);

fn keepass_folder(data_dir: &Path, user_id: i64) -> PathBuf {
    data_dir.join("keepass").join(format!("u{user_id}"))
}

fn keepass_file_path(data_dir: &Path, user_id: i64) -> PathBuf {
    keepass_folder(data_dir, user_id).join("vault.kdbx")
}

fn hash_webdav_password(password: &str, salt: &[u8; 16]) -> [u8; 32] {
    let params = Params::new(HASH_MEMORY_KIB, HASH_PASSES, HASH_LANES, Some(32))
        .expect("fixed webdav argon2 parameters are valid");
    let hasher = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut out = [0_u8; 32];
    hasher
        .hash_password_into(password.as_bytes(), salt, &mut out)
        .expect("argon2 output length is 32 bytes");
    out
}

fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    let mut diff = 0_u8;
    for (a, b) in left.iter().zip(right.iter()) {
        diff |= a ^ b;
    }
    diff == 0
}

fn compute_etag(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut hex = String::with_capacity(34);
    hex.push('"');
    for byte in &digest[..16] {
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex.push('"');
    hex
}

fn format_webdav_password(raw: &[u8; 20]) -> Zeroizing<String> {
    let encoded = Zeroizing::new(BASE32_NOPAD.encode(raw));
    let mut formatted = Zeroizing::new(String::with_capacity(40));
    for (index, ch) in encoded.chars().enumerate() {
        if index > 0 && index % 4 == 0 {
            formatted.push('-');
        }
        formatted.push(ch);
    }
    formatted
}

fn validate_kdbx(bytes: &[u8]) -> Result<(), ApiError> {
    if bytes.len() < 32 || bytes.len() > LARGEST_KDBX_BYTES {
        return Err(ApiError::Invalid {
            field: "data",
            detail: "A KeePass file must be between 32 bytes and 50 MB.",
        });
    }
    if bytes[..4] != KDBX_MAGIC {
        return Err(ApiError::Invalid {
            field: "data",
            detail: "Only encrypted KeePass (.kdbx) files are accepted.",
        });
    }
    Ok(())
}

fn read_meta(
    connection: &Connection,
    user_id: i64,
) -> Result<Option<(String, u64, u64)>, rusqlite::Error> {
    connection
        .query_row(
            "SELECT etag, byte_len, updated_at_ms FROM keepass_files WHERE user_id = ?1",
            params![user_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
}

pub(crate) fn status(
    connection: &Connection,
    user_id: i64,
) -> Result<WebDavStatusResponse, ApiError> {
    let username: String = connection
        .query_row(
            "SELECT username FROM users WHERE id = ?1",
            params![user_id],
            |row| row.get(0),
        )
        .optional()?
        .ok_or(ApiError::SignedOut)?;
    let enabled = connection
        .query_row(
            "SELECT 1 FROM webdav_access WHERE user_id = ?1",
            params![user_id],
            |_| Ok(()),
        )
        .optional()?
        .is_some();
    let meta = read_meta(connection, user_id)?;
    Ok(WebDavStatusResponse {
        enabled,
        username,
        path: WEBDAV_PATH.to_owned(),
        etag: meta.as_ref().map(|(etag, _, _)| etag.clone()),
        byte_len: meta.as_ref().map(|(_, len, _)| *len),
        updated_at_ms: meta.as_ref().map(|(_, _, updated)| *updated),
    })
}

pub(crate) async fn enable(app: &App, user_id: i64) -> Result<WebDavEnableResponse, ApiError> {
    let raw = Zeroizing::new(random_bytes::<20>());
    let password = format_webdav_password(&raw);
    let salt = random_bytes::<16>();
    let password_for_hash = password.clone();
    let hash = tokio::task::spawn_blocking(move || hash_webdav_password(&password_for_hash, &salt))
        .await
        .map_err(|error| ApiError::Db(crate::db::DbError::Task(error)))?;
    let now_ms = app.clock.now_ms();
    let username = app
        .db
        .call(move |connection| {
            let username: String = connection
                .query_row(
                    "SELECT username FROM users WHERE id = ?1",
                    params![user_id],
                    |row| row.get(0),
                )
                .optional()?
                .ok_or(ApiError::SignedOut)?;
            connection.execute(
                "INSERT INTO webdav_access (user_id, salt, password_hash, created_at_ms)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT (user_id) DO UPDATE
                 SET salt = excluded.salt, password_hash = excluded.password_hash, created_at_ms = excluded.created_at_ms",
                params![user_id, salt.as_slice(), hash.as_slice(), now_ms],
            )?;
            Ok::<String, ApiError>(username)
        })
        .await?;
    Ok(WebDavEnableResponse {
        username,
        password: password.to_string(),
        path: WEBDAV_PATH.to_owned(),
    })
}

pub(crate) fn disable(connection: &Connection, user_id: i64) -> Result<(), ApiError> {
    connection.execute(
        "DELETE FROM webdav_access WHERE user_id = ?1",
        params![user_id],
    )?;
    Ok(())
}

pub(crate) async fn put_file(
    app: &App,
    user_id: i64,
    request: PutKeePassFileRequest,
) -> Result<KeePassFileInfoResponse, ApiError> {
    write_kdbx_bytes(
        app,
        user_id,
        &request.data.0,
        request.expected_etag.as_deref(),
    )
    .await
}

pub(crate) async fn get_file(app: &App, user_id: i64) -> Result<KeePassFileResponse, ApiError> {
    let (etag, byte_len, updated_at_ms) = app
        .db
        .call(move |connection| read_meta(connection, user_id).map_err(ApiError::from))
        .await?
        .ok_or(ApiError::NotFound)?;
    let path = keepass_file_path(&app.config.data_dir, user_id);
    let data = tokio::task::spawn_blocking(move || std::fs::read(&path))
        .await
        .map_err(|error| ApiError::Db(crate::db::DbError::Task(error)))?
        .map_err(|error| {
            if error.kind() == std::io::ErrorKind::NotFound {
                ApiError::NotFound
            } else {
                ApiError::Storage(error)
            }
        })?;
    Ok(KeePassFileResponse {
        etag,
        byte_len,
        updated_at_ms,
        data: Blob(data),
    })
}

async fn write_kdbx_bytes(
    app: &App,
    user_id: i64,
    bytes: &[u8],
    expected_etag: Option<&str>,
) -> Result<KeePassFileInfoResponse, ApiError> {
    validate_kdbx(bytes)?;
    let _guard = app.keepass_lock.0.lock().await;
    let etag = compute_etag(bytes);
    let byte_len = u64::try_from(bytes.len()).expect("slice length fits in u64");
    let now_ms = app.clock.now_ms();
    let expected = expected_etag.map(str::to_owned);
    app.db
        .call(move |connection| {
            let has_vault = connection
                .query_row(
                    "SELECT 1 FROM vaults WHERE user_id = ?1",
                    params![user_id],
                    |_| Ok(()),
                )
                .optional()?
                .is_some();
            if !has_vault {
                return Err(ApiError::NotFound);
            }
            if let Some(wanted) = expected {
                let current = read_meta(connection, user_id)?.map(|(tag, _, _)| tag);
                if current.as_deref() != Some(wanted.as_str()) {
                    return Err(ApiError::Outdated);
                }
            }
            Ok::<(), ApiError>(())
        })
        .await?;
    let folder = keepass_folder(&app.config.data_dir, user_id);
    let final_path = keepass_file_path(&app.config.data_dir, user_id);
    let temp_path = folder.join(format!(
        "vault-{}.tmp",
        keepsake_protocol::LoginId::random()
    ));
    let copy = bytes.to_vec();
    tokio::task::spawn_blocking(move || -> Result<(), ApiError> {
        prepare_folder(&folder)?;
        std::fs::write(&temp_path, &copy)?;
        restrict_file(&temp_path)?;
        std::fs::rename(&temp_path, &final_path)?;
        Ok(())
    })
    .await
    .map_err(|error| ApiError::Db(crate::db::DbError::Task(error)))??;
    let saved_etag = etag.clone();
    app.db
        .call(move |connection| {
            let transaction =
                connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
            transaction.execute(
                "INSERT INTO keepass_files (user_id, etag, byte_len, updated_at_ms)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT (user_id) DO UPDATE
                 SET etag = excluded.etag, byte_len = excluded.byte_len, updated_at_ms = excluded.updated_at_ms",
                params![user_id, saved_etag, byte_len, now_ms],
            )?;
            transaction.commit()?;
            Ok::<(), ApiError>(())
        })
        .await?;
    Ok(KeePassFileInfoResponse {
        etag,
        byte_len,
        updated_at_ms: now_ms,
    })
}

fn parse_basic_auth(headers: &HeaderMap) -> Option<(String, Zeroizing<String>)> {
    let raw = headers.get(header::AUTHORIZATION)?.to_str().ok()?;
    let encoded = raw.strip_prefix("Basic ")?;
    let decoded = Zeroizing::new(STANDARD.decode(encoded.trim()).ok()?);
    let text = Zeroizing::new(String::from_utf8(decoded.to_vec()).ok()?);
    let (user, pass) = text.split_once(':')?;
    if user.is_empty() || pass.is_empty() {
        return None;
    }
    Some((user.to_ascii_lowercase(), Zeroizing::new(pass.to_owned())))
}

async fn authenticate_webdav(app: &App, headers: &HeaderMap) -> Result<Option<i64>, ApiError> {
    let Some((username, password)) = parse_basic_auth(headers) else {
        return Ok(None);
    };
    let stored: Option<(i64, Vec<u8>, Vec<u8>)> = app
        .db
        .call(move |connection| {
            connection
                .query_row(
                    "SELECT u.id, w.salt, w.password_hash
                     FROM webdav_access w JOIN users u ON u.id = w.user_id
                     WHERE u.username = ?1",
                    params![username],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .optional()
                .map_err(ApiError::from)
        })
        .await?;
    let result = tokio::task::spawn_blocking(move || {
        if let Some((user_id, salt, expected_hash)) = stored {
            let Ok(salt_arr) = <[u8; 16]>::try_from(salt.as_slice()) else {
                return None;
            };
            let actual = hash_webdav_password(&password, &salt_arr);
            constant_time_eq(&actual, &expected_hash).then_some(user_id)
        } else {
            let _ = hash_webdav_password(&password, &DUMMY_SALT);
            None
        }
    })
    .await
    .map_err(|error| ApiError::Db(crate::db::DbError::Task(error)))?;
    Ok(result)
}

fn raw_response(mut response: Response) -> Response {
    response.extensions_mut().insert(WebDavRaw);
    response
}

fn unauthorized_webdav() -> Response {
    let mut response = StatusCode::UNAUTHORIZED.into_response();
    response.headers_mut().insert(
        header::WWW_AUTHENTICATE,
        HeaderValue::from_static("Basic realm=\"Keepsake\", charset=\"UTF-8\""),
    );
    raw_response(response)
}

fn format_http_date(ms: u64) -> String {
    let secs = ms / 1000;
    let days = secs / 86_400;
    let rem = secs % 86_400;
    let hour = rem / 3600;
    let min = (rem % 3600) / 60;
    let sec = rem % 60;
    let (year, month, day) = civil_from_days(days);
    let weekday =
        ["Thu", "Fri", "Sat", "Sun", "Mon", "Tue", "Wed"][usize::try_from(days % 7).unwrap_or(0)];
    let month_name = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ][usize::from(month.saturating_sub(1)).min(11)];
    format!("{weekday}, {day:02} {month_name} {year:04} {hour:02}:{min:02}:{sec:02} GMT")
}

fn civil_from_days(days_since_epoch: u64) -> (u64, u8, u8) {
    let z = days_since_epoch + 719_468;
    let era = z / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    (
        year,
        u8::try_from(m).unwrap_or(1),
        u8::try_from(d).unwrap_or(1),
    )
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum PropfindScope {
    RootOnly,
    RootWithChildren,
    FileOnly,
}

fn propfind_xml(scope: PropfindScope, meta: Option<&(String, u64, u64)>) -> String {
    let mut xml =
        String::from("<?xml version=\"1.0\" encoding=\"utf-8\"?><D:multistatus xmlns:D=\"DAV:\">");
    if matches!(
        scope,
        PropfindScope::RootOnly | PropfindScope::RootWithChildren
    ) {
        xml.push_str(
            "<D:response><D:href>/webdav/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype><D:displayname>Keepsake</D:displayname></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>",
        );
    }
    if matches!(
        scope,
        PropfindScope::RootWithChildren | PropfindScope::FileOnly
    ) && let Some((etag, byte_len, updated_at_ms)) = meta
    {
        let last_mod = format_http_date(*updated_at_ms);
        let _ = write!(
            &mut xml,
            "<D:response><D:href>/webdav/vault.kdbx</D:href><D:propstat><D:prop><D:resourcetype/><D:displayname>vault.kdbx</D:displayname><D:getcontenttype>application/octet-stream</D:getcontenttype><D:getcontentlength>{byte_len}</D:getcontentlength><D:getetag>{etag}</D:getetag><D:getlastmodified>{last_mod}</D:getlastmodified></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>"
        );
    }
    xml.push_str("</D:multistatus>");
    xml
}

pub(crate) async fn handle_webdav(
    app: &App,
    network: std::net::IpAddr,
    method: &Method,
    path: &str,
    headers: &HeaderMap,
    body: Bytes,
) -> Result<Response, ApiError> {
    let now_ms = app.clock.now_ms();
    app.limits
        .check(crate::limits::LimitKey::Signed(network), now_ms)?;
    let has_auth_header = headers.contains_key(header::AUTHORIZATION);
    let Some(user_id) = authenticate_webdav(app, headers).await? else {
        if has_auth_header {
            app.limits
                .check(crate::limits::LimitKey::SignIn(network), now_ms)?;
        }
        return Ok(unauthorized_webdav());
    };
    let is_root = path == "/webdav" || path == "/webdav/";
    let is_file = path == WEBDAV_PATH;
    if !is_root && !is_file {
        return Ok(raw_response(StatusCode::NOT_FOUND.into_response()));
    }
    match method.as_str() {
        "OPTIONS" => Ok(options_response()),
        "PROPFIND" => propfind_response(app, user_id, is_root, headers).await,
        "GET" | "HEAD" if is_file => get_head_response(app, user_id, method == Method::HEAD).await,
        "PUT" if is_file => put_webdav_response(app, user_id, headers, &body).await,
        "LOCK" if is_file => Ok(lock_response()),
        "UNLOCK" if is_file => Ok(raw_response(StatusCode::NO_CONTENT.into_response())),
        _ => Ok(raw_response(StatusCode::METHOD_NOT_ALLOWED.into_response())),
    }
}

fn options_response() -> Response {
    let mut response = StatusCode::OK.into_response();
    let headers = response.headers_mut();
    headers.insert(
        header::ALLOW,
        HeaderValue::from_static("OPTIONS, PROPFIND, GET, HEAD, PUT, LOCK, UNLOCK"),
    );
    headers.insert("dav", HeaderValue::from_static("1, 2"));
    headers.insert("ms-author-via", HeaderValue::from_static("DAV"));
    raw_response(response)
}

async fn propfind_response(
    app: &App,
    user_id: i64,
    is_root: bool,
    headers: &HeaderMap,
) -> Result<Response, ApiError> {
    let meta = app
        .db
        .call(move |connection| read_meta(connection, user_id).map_err(ApiError::from))
        .await?;
    if !is_root && meta.is_none() {
        return Ok(raw_response(StatusCode::NOT_FOUND.into_response()));
    }
    let depth_one = headers
        .get("depth")
        .and_then(|v| v.to_str().ok())
        .is_none_or(|d| d.trim() != "0");
    let scope = match (is_root, depth_one) {
        (true, true) => PropfindScope::RootWithChildren,
        (true, false) => PropfindScope::RootOnly,
        (false, _) => PropfindScope::FileOnly,
    };
    let xml = propfind_xml(scope, meta.as_ref());
    let mut response = Response::builder()
        .status(StatusCode::MULTI_STATUS)
        .header(header::CONTENT_TYPE, "application/xml; charset=utf-8")
        .header("dav", "1, 2")
        .body(Body::from(xml))
        .expect("valid webdav multistatus response");
    response.extensions_mut().insert(WebDavRaw);
    Ok(response)
}

async fn get_head_response(app: &App, user_id: i64, is_head: bool) -> Result<Response, ApiError> {
    let Some((etag, byte_len, updated_at_ms)) = app
        .db
        .call(move |connection| read_meta(connection, user_id).map_err(ApiError::from))
        .await?
    else {
        return Ok(raw_response(StatusCode::NOT_FOUND.into_response()));
    };
    let bytes = if is_head {
        Vec::new()
    } else {
        let path = keepass_file_path(&app.config.data_dir, user_id);
        match tokio::task::spawn_blocking(move || std::fs::read(&path))
            .await
            .map_err(|error| ApiError::Db(crate::db::DbError::Task(error)))?
        {
            Ok(data) => data,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(raw_response(StatusCode::NOT_FOUND.into_response()));
            }
            Err(error) => return Err(ApiError::Storage(error)),
        }
    };
    let response = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .header(header::CONTENT_LENGTH, byte_len.to_string())
        .header(header::ETAG, etag)
        .header(header::LAST_MODIFIED, format_http_date(updated_at_ms))
        .body(Body::from(bytes))
        .expect("valid webdav get response");
    Ok(raw_response(response))
}

async fn put_webdav_response(
    app: &App,
    user_id: i64,
    headers: &HeaderMap,
    body: &[u8],
) -> Result<Response, ApiError> {
    let expected = headers
        .get(header::IF_MATCH)
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .filter(|value| *value != "*");
    let had_existing = app
        .db
        .call(move |connection| read_meta(connection, user_id).map_err(ApiError::from))
        .await?
        .is_some();
    match write_kdbx_bytes(app, user_id, body, expected).await {
        Ok(info) => {
            let status = if had_existing {
                StatusCode::NO_CONTENT
            } else {
                StatusCode::CREATED
            };
            let response = Response::builder()
                .status(status)
                .header(header::ETAG, info.etag)
                .body(Body::empty())
                .expect("valid webdav put response");
            Ok(raw_response(response))
        }
        Err(ApiError::Outdated) => Ok(raw_response(
            StatusCode::PRECONDITION_FAILED.into_response(),
        )),
        Err(ApiError::Invalid { .. }) => Ok(raw_response(StatusCode::BAD_REQUEST.into_response())),
        Err(error) => Err(error),
    }
}

fn lock_response() -> Response {
    let token = format!("opaquelocktoken:{}", keepsake_protocol::LoginId::random());
    let xml = format!(
        "<?xml version=\"1.0\" encoding=\"utf-8\"?><D:prop xmlns:D=\"DAV:\"><D:lockdiscovery><D:activelock><D:locktype><D:write/></D:locktype><D:lockscope><D:exclusive/></D:lockscope><D:depth>0</D:depth><D:timeout>Second-60</D:timeout><D:locktoken><D:href>{token}</D:href></D:locktoken></D:activelock></D:lockdiscovery></D:prop>"
    );
    let response = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/xml; charset=utf-8")
        .header("lock-token", format!("<{token}>"))
        .body(Body::from(xml))
        .expect("valid webdav lock response");
    raw_response(response)
}
