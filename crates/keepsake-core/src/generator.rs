use std::sync::LazyLock;

use keepsake_protocol::random_bytes;
use serde::Deserialize;
use zeroize::Zeroizing;

use crate::error::CoreError;

const LOWER: &str = "abcdefghijklmnopqrstuvwxyz";
const UPPER: &str = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const DIGITS: &str = "0123456789";
const SYMBOLS: &str = "!@#$%^&*()-_=+[]{};:,.?/";
const LOOKALIKES: &str = "0O1lI|5S8B";
const LONGEST: usize = 256;
const MOST_WORDS: usize = 32;
const LONGEST_SEPARATOR: usize = 16;

static WORDS: LazyLock<Vec<&str>> = LazyLock::new(|| {
    include_str!("../assets/eff_large.wordlist")
        .lines()
        .collect()
});

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PasswordOptions {
    pub length: usize,
    pub kinds: Vec<CharacterKind>,
    pub skip_lookalikes: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CharacterKind {
    Lower,
    Upper,
    Digits,
    Symbols,
}

impl CharacterKind {
    fn letters(self, skip_lookalikes: bool) -> Vec<char> {
        let all = match self {
            Self::Lower => LOWER,
            Self::Upper => UPPER,
            Self::Digits => DIGITS,
            Self::Symbols => SYMBOLS,
        };
        all.chars()
            .filter(|letter| !skip_lookalikes || !LOOKALIKES.contains(*letter))
            .collect()
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PassphraseOptions {
    pub words: usize,
    pub separator: String,
}

pub fn password(options: &PasswordOptions) -> Result<Zeroizing<String>, CoreError> {
    let mut kinds = Vec::with_capacity(options.kinds.len());
    for kind in &options.kinds {
        if !kinds.contains(kind) {
            kinds.push(*kind);
        }
    }
    let sets: Vec<Vec<char>> = kinds
        .into_iter()
        .map(|kind| kind.letters(options.skip_lookalikes))
        .collect();
    let is_possible = !sets.is_empty() && (sets.len()..=LONGEST).contains(&options.length);
    if !is_possible {
        return Err(CoreError::BadGeneratorOptions);
    }
    let alphabet = sets.concat();
    loop {
        let candidate: Zeroizing<String> = (0..options.length)
            .map(|_| *pick(&alphabet))
            .collect::<String>()
            .into();
        let has_every_kind = sets
            .iter()
            .all(|set| candidate.chars().any(|letter| set.contains(&letter)));
        if has_every_kind {
            return Ok(candidate);
        }
    }
}

pub fn passphrase(options: &PassphraseOptions) -> Result<Zeroizing<String>, CoreError> {
    if !(1..=MOST_WORDS).contains(&options.words)
        || options.separator.chars().count() > LONGEST_SEPARATOR
    {
        return Err(CoreError::BadGeneratorOptions);
    }
    let words: Vec<&str> = (0..options.words).map(|_| *pick(&WORDS)).collect();
    Ok(Zeroizing::new(words.join(&options.separator)))
}

fn pick<Choice>(choices: &[Choice]) -> &Choice {
    let count = u32::try_from(choices.len()).expect("generator choices number in the thousands");
    let fair_limit = u32::MAX - u32::MAX % count;
    loop {
        let drawn = u32::from_le_bytes(random_bytes());
        if drawn < fair_limit {
            let index = usize::try_from(drawn % count).expect("an index below the length fits");
            return &choices[index];
        }
    }
}
