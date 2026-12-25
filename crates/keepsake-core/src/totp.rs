use data_encoding::BASE32_NOPAD;
use hmac::digest::KeyInit;
use hmac::{Hmac, Mac};
use serde::Serialize;
use sha1::Sha1;
use sha2::{Sha256, Sha512};
use url::Url;
use zeroize::Zeroizing;

use crate::error::CoreError;

const DEFAULT_DIGITS: u32 = 6;
const DEFAULT_PERIOD_SECS: u64 = 30;
const LONGEST_PERIOD_SECS: u64 = 3600;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OneTimeCode {
    pub code: String,
    pub expires_in_secs: u64,
    pub period_secs: u64,
}

#[derive(Clone, Copy)]
enum HashKind {
    Sha1,
    Sha256,
    Sha512,
}

struct Setup {
    seed: Zeroizing<Vec<u8>>,
    hash: HashKind,
    digits: u32,
    period_secs: u64,
}

pub fn one_time_code(setup: &str, now_secs: u64) -> Result<OneTimeCode, CoreError> {
    let setup = parse(setup).ok_or(CoreError::BadOneTimeCode)?;
    let counter = (now_secs / setup.period_secs).to_be_bytes();
    let digest = match setup.hash {
        HashKind::Sha1 => tag::<Hmac<Sha1>>(&setup.seed, &counter),
        HashKind::Sha256 => tag::<Hmac<Sha256>>(&setup.seed, &counter),
        HashKind::Sha512 => tag::<Hmac<Sha512>>(&setup.seed, &counter),
    };
    let truncated = truncate(&digest).ok_or(CoreError::BadOneTimeCode)?;
    let width = usize::try_from(setup.digits).or(Err(CoreError::BadOneTimeCode))?;
    let number = truncated % 10_u32.pow(setup.digits);
    Ok(OneTimeCode {
        code: format!("{number:0width$}"),
        expires_in_secs: setup.period_secs - now_secs % setup.period_secs,
        period_secs: setup.period_secs,
    })
}

fn tag<Algorithm: Mac + KeyInit>(seed: &[u8], message: &[u8]) -> Zeroizing<Vec<u8>> {
    let mut mac =
        <Algorithm as KeyInit>::new_from_slice(seed).expect("HMAC accepts a key of any length");
    mac.update(message);
    Zeroizing::new(mac.finalize().into_bytes().to_vec())
}

fn truncate(digest: &[u8]) -> Option<u32> {
    let offset = usize::from(digest.last()? & 0x0f);
    let (window, _) = digest.get(offset..)?.split_first_chunk::<4>()?;
    Some(u32::from_be_bytes(*window) & 0x7fff_ffff)
}

fn parse(setup: &str) -> Option<Setup> {
    let setup = setup.trim();
    if !setup.starts_with("otpauth://") {
        return Some(Setup {
            seed: decode_seed(setup)?,
            hash: HashKind::Sha1,
            digits: DEFAULT_DIGITS,
            period_secs: DEFAULT_PERIOD_SECS,
        });
    }
    let url = Url::parse(setup).ok()?;
    if url.host_str() != Some("totp") {
        return None;
    }
    let find = |name: &str| {
        url.query_pairs()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value)
    };
    let hash = match find("algorithm").map(|name| name.to_ascii_uppercase()) {
        None => HashKind::Sha1,
        Some(name) => match name.as_str() {
            "SHA1" => HashKind::Sha1,
            "SHA256" => HashKind::Sha256,
            "SHA512" => HashKind::Sha512,
            _ => return None,
        },
    };
    let digits = find("digits").map_or(Some(DEFAULT_DIGITS), |text| text.parse().ok())?;
    let period_secs = find("period").map_or(Some(DEFAULT_PERIOD_SECS), |text| text.parse().ok())?;
    let is_sane = (6..=9).contains(&digits) && (1..=LONGEST_PERIOD_SECS).contains(&period_secs);
    is_sane.then_some(Setup {
        seed: decode_seed(&find("secret")?)?,
        hash,
        digits,
        period_secs,
    })
}

fn decode_seed(text: &str) -> Option<Zeroizing<Vec<u8>>> {
    let letters: Zeroizing<String> = text
        .chars()
        .filter(|letter| !letter.is_whitespace() && *letter != '-')
        .map(|letter| letter.to_ascii_uppercase())
        .collect::<String>()
        .into();
    BASE32_NOPAD
        .decode(letters.trim_end_matches('=').as_bytes())
        .ok()
        .filter(|seed| !seed.is_empty())
        .map(Zeroizing::new)
}
