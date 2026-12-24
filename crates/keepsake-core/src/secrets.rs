use data_encoding::BASE32_NOPAD;
use hmac::{Hmac, Mac};
use keepsake_protocol::{framed, random_bytes};
use sha2::{Digest, Sha256};
use unicode_normalization::UnicodeNormalization;
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

use crate::error::CoreError;

pub const SHORTEST_PASSWORD: usize = 12;
pub const LONGEST_PASSWORD: usize = 1024;

const SECRET_KEY_BYTES: usize = 20;
const CHECKSUM_LETTERS: usize = 4;
const PREFIX: &str = "KS1";
const GROUP_LETTERS: usize = 4;

#[derive(Clone, Eq, Zeroize, ZeroizeOnDrop)]
pub struct SecretKey([u8; SECRET_KEY_BYTES]);

impl PartialEq for SecretKey {
    fn eq(&self, other: &Self) -> bool {
        constant_time_eq(&self.0, &other.0)
    }
}

fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    let mut diff = 0_u8;
    for (left_byte, right_byte) in left.iter().zip(right.iter()) {
        diff |= left_byte ^ right_byte;
    }
    diff == 0
}

impl SecretKey {
    #[must_use]
    pub fn generate() -> Self {
        Self(random_bytes())
    }

    pub fn parse(text: &str) -> Result<Self, CoreError> {
        let letters: Zeroizing<String> = text
            .chars()
            .filter(|letter| !letter.is_whitespace() && *letter != '-')
            .map(|letter| letter.to_ascii_uppercase())
            .collect::<String>()
            .into();
        let body: Zeroizing<String> = letters
            .strip_prefix(PREFIX)
            .ok_or(CoreError::BadSecretKey)?
            .chars()
            .map(|letter| match letter {
                '0' => 'O',
                '1' => 'I',
                '8' => 'B',
                other => other,
            })
            .collect::<String>()
            .into();
        let split = body.len().saturating_sub(CHECKSUM_LETTERS);
        let (encoded, checksum) = body
            .split_at_checked(split)
            .ok_or(CoreError::BadSecretKey)?;
        let decoded = BASE32_NOPAD
            .decode(encoded.as_bytes())
            .map(Zeroizing::new)
            .or(Err(CoreError::BadSecretKey))?;
        let key = <[u8; SECRET_KEY_BYTES]>::try_from(decoded.as_slice())
            .map(Self)
            .or(Err(CoreError::BadSecretKey))?;
        let expected = key.checksum();
        if constant_time_eq(expected.as_bytes(), checksum.as_bytes()) {
            Ok(key)
        } else {
            Err(CoreError::BadSecretKey)
        }
    }

    #[must_use]
    pub fn to_text(&self) -> Zeroizing<String> {
        let mut letters = Zeroizing::new(BASE32_NOPAD.encode(&self.0));
        letters.push_str(&self.checksum());
        let mut text = Zeroizing::new(String::with_capacity(PREFIX.len() + letters.len() * 2));
        text.push_str(PREFIX);
        for (position, letter) in letters.chars().enumerate() {
            if position % GROUP_LETTERS == 0 {
                text.push('-');
            }
            text.push(letter);
        }
        text
    }

    pub(crate) fn as_bytes(&self) -> &[u8] {
        &self.0
    }

    fn checksum(&self) -> String {
        let digest = Sha256::digest(framed("keepsake/v1/secret-key-checksum", &[&self.0]));
        let mut letters = BASE32_NOPAD.encode(&digest);
        letters.truncate(CHECKSUM_LETTERS);
        letters
    }
}

impl std::fmt::Debug for SecretKey {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("SecretKey([redacted])")
    }
}

pub(crate) fn normalized(password: &str) -> Zeroizing<String> {
    Zeroizing::new(password.nfc().collect())
}

pub(crate) fn sign_in_password(password: &str, secret_key: &SecretKey) -> Zeroizing<[u8; 32]> {
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(secret_key.as_bytes())
        .expect("HMAC accepts a key of any length");
    let message = Zeroizing::new(framed(
        "keepsake/v1/sign-in-password",
        &[normalized(password).as_bytes()],
    ));
    mac.update(&message);
    Zeroizing::new(mac.finalize().into_bytes().into())
}

pub fn check_master_password(master_password: &str) -> Result<(), CoreError> {
    let master = normalized(master_password);
    let length = master.chars().count();
    if length < SHORTEST_PASSWORD {
        return Err(CoreError::ShortPassword {
            shortest: SHORTEST_PASSWORD,
        });
    }
    if length > LONGEST_PASSWORD {
        return Err(CoreError::LongPassword {
            longest: LONGEST_PASSWORD,
        });
    }
    Ok(())
}

pub fn check_new_passwords(server_password: &str, master_password: &str) -> Result<(), CoreError> {
    let server = normalized(server_password);
    let master = normalized(master_password);
    let server_length = server.chars().count();
    let master_length = master.chars().count();
    if server_length < SHORTEST_PASSWORD || master_length < SHORTEST_PASSWORD {
        return Err(CoreError::ShortPassword {
            shortest: SHORTEST_PASSWORD,
        });
    }
    if server_length > LONGEST_PASSWORD || master_length > LONGEST_PASSWORD {
        return Err(CoreError::LongPassword {
            longest: LONGEST_PASSWORD,
        });
    }
    if server == master {
        return Err(CoreError::ReusedPassword);
    }
    Ok(())
}
