use std::fmt::Write as _;

use axum::body::Body;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};

use super::WebDavRaw;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum PropfindScope {
    RootOnly,
    RootWithChildren,
    FileOnly,
}

pub(super) fn raw_response(mut response: Response) -> Response {
    response.extensions_mut().insert(WebDavRaw);
    response
}

pub(super) fn unauthorized_webdav() -> Response {
    let mut response = StatusCode::UNAUTHORIZED.into_response();
    response.headers_mut().insert(
        header::WWW_AUTHENTICATE,
        HeaderValue::from_static("Basic realm=\"Keepsake\", charset=\"UTF-8\""),
    );
    raw_response(response)
}

pub(super) fn options_response() -> Response {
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

pub(super) fn lock_response() -> Response {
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

pub(super) fn format_http_date(ms: u64) -> String {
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

pub(super) fn propfind_xml(scope: PropfindScope, meta: Option<&(String, u64, u64)>) -> String {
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
