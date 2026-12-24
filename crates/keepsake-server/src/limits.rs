use std::collections::HashMap;
use std::net::IpAddr;

use parking_lot::Mutex;

use crate::error::ApiError;

const WINDOW_MS: u64 = 300_000;
const MOST_KEYS: usize = 100_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum LimitKey {
    SignIn(IpAddr),
    SignInFinish(IpAddr),
    Register(IpAddr),
    Signed(IpAddr),
}

impl LimitKey {
    fn most_per_window(self) -> u32 {
        match self {
            Self::SignIn(_) => 20,
            Self::SignInFinish(_) => 30,
            Self::Register(_) => 10,
            Self::Signed(_) => 600,
        }
    }
}

#[derive(Clone, Copy)]
struct Window {
    started_at_ms: u64,
    count: u32,
}

#[derive(Default)]
pub(crate) struct Limits(Mutex<HashMap<LimitKey, Window>>);

impl Limits {
    pub(crate) fn check(&self, key: LimitKey, now_ms: u64) -> Result<(), ApiError> {
        match count(&mut self.0.lock(), key, now_ms) {
            None => Ok(()),
            Some(retry_after_secs) => Err(ApiError::TooMany { retry_after_secs }),
        }
    }
}

fn count(windows: &mut HashMap<LimitKey, Window>, key: LimitKey, now_ms: u64) -> Option<u64> {
    let is_open = |window: &Window| now_ms.saturating_sub(window.started_at_ms) < WINDOW_MS;
    if windows.len() >= MOST_KEYS {
        windows.retain(|_, window| is_open(window));
    }
    if windows.len() >= MOST_KEYS && !windows.contains_key(&key) {
        return Some(WINDOW_MS / 1000);
    }
    let fresh = Window {
        started_at_ms: now_ms,
        count: 0,
    };
    let window = windows.entry(key).or_insert(fresh);
    if !is_open(window) {
        *window = fresh;
    }
    if window.count >= key.most_per_window() {
        let waited_ms = now_ms.saturating_sub(window.started_at_ms);
        return Some((WINDOW_MS - waited_ms).div_ceil(1000));
    }
    window.count += 1;
    None
}

pub(crate) fn network_of(address: IpAddr) -> IpAddr {
    match address.to_canonical() {
        IpAddr::V4(address) => IpAddr::V4(address),
        IpAddr::V6(address) => {
            let prefix = u128::from(address) & (u128::MAX << 64);
            IpAddr::V6(prefix.into())
        }
    }
}
