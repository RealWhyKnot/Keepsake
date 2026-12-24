use std::borrow::Cow;
use std::fmt::Write;
use std::str::FromStr;

use serde::de::Error;
use serde::{Deserialize, Deserializer, Serialize, Serializer};

use crate::random::random_bytes;

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
#[error("an id is 32 lowercase hex digits")]
pub struct IdError;

fn parse(text: &str) -> Result<[u8; 16], IdError> {
    let is_lower_hex = text
        .bytes()
        .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte));
    if text.len() != 32 || !is_lower_hex {
        return Err(IdError);
    }
    u128::from_str_radix(text, 16)
        .map(u128::to_be_bytes)
        .or(Err(IdError))
}

macro_rules! id_type {
    ($name:ident) => {
        #[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
        pub struct $name([u8; 16]);

        impl $name {
            pub fn random() -> Self {
                Self(random_bytes())
            }

            pub const fn from_bytes(bytes: [u8; 16]) -> Self {
                Self(bytes)
            }

            pub const fn as_bytes(&self) -> &[u8; 16] {
                &self.0
            }
        }

        impl std::fmt::Display for $name {
            fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                self.0
                    .iter()
                    .try_for_each(|byte| write!(formatter, "{byte:02x}"))
            }
        }

        impl std::fmt::Debug for $name {
            fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                formatter.write_str(concat!(stringify!($name), "("))?;
                std::fmt::Display::fmt(self, formatter)?;
                formatter.write_char(')')
            }
        }

        impl FromStr for $name {
            type Err = IdError;

            fn from_str(text: &str) -> Result<Self, Self::Err> {
                parse(text).map(Self)
            }
        }

        impl Serialize for $name {
            fn serialize<Target: Serializer>(
                &self,
                target: Target,
            ) -> Result<Target::Ok, Target::Error> {
                target.collect_str(self)
            }
        }

        impl<'de> Deserialize<'de> for $name {
            fn deserialize<Source: Deserializer<'de>>(
                source: Source,
            ) -> Result<Self, Source::Error> {
                let text = Cow::<'de, str>::deserialize(source)?;
                text.parse().map_err(Source::Error::custom)
            }
        }
    };
}

id_type!(AttachmentId);
id_type!(ItemId);
id_type!(LoginId);
id_type!(SessionId);
id_type!(VaultId);
