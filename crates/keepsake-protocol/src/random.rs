use core::convert::Infallible;

use rand_core::{Rng, TryCryptoRng, TryRng};

#[must_use]
pub fn random_bytes<const LENGTH: usize>() -> [u8; LENGTH] {
    let mut bytes = [0_u8; LENGTH];
    OsRandom.fill_bytes(&mut bytes);
    bytes
}

#[derive(Clone, Copy, Debug, Default)]
pub struct OsRandom;

impl TryRng for OsRandom {
    type Error = Infallible;

    fn try_next_u32(&mut self) -> Result<u32, Infallible> {
        Ok(u32::from_le_bytes(random_bytes()))
    }

    fn try_next_u64(&mut self) -> Result<u64, Infallible> {
        Ok(u64::from_le_bytes(random_bytes()))
    }

    fn try_fill_bytes(&mut self, destination: &mut [u8]) -> Result<(), Infallible> {
        getrandom::fill(destination).expect("the operating system provides secure random bytes");
        Ok(())
    }
}

impl TryCryptoRng for OsRandom {}
