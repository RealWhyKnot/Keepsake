use keepsake_protocol::{AttachmentId, Blob, ItemId};
use serde::{Deserialize, Serialize};
use zeroize::Zeroize;

pub(super) const MOST_PAST_ENTRIES: usize = 20;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Content {
    Entry(Box<Entry>),
    Group(Group),
    #[serde(rename_all = "camelCase")]
    Deleted {
        deleted_at_ms: u64,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub data: EntryData,
    pub group: Option<ItemId>,
    pub created_at_ms: u64,
    pub modified_at_ms: u64,
    #[serde(default)]
    pub history: Vec<PastEntry>,
}

#[derive(Clone, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, Zeroize)]
#[serde(rename_all = "camelCase", default)]
pub struct EntryData {
    pub title: String,
    pub username: String,
    pub password: String,
    pub urls: Vec<String>,
    pub notes: String,
    pub otp: String,
    pub tags: Vec<String>,
    pub custom: Vec<CustomField>,
    pub attachments: Vec<AttachmentMeta>,
    pub passkeys: Vec<PasskeyCredential>,
}

#[derive(Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PasskeyCredential {
    pub credential_id: Blob,
    pub rp_id: String,
    pub rp_name: String,
    pub user_handle: Blob,
    pub user_name: String,
    pub user_display_name: String,
    pub private_key_pkcs8: Blob,
    pub sign_count: u32,
    pub created_at_ms: u64,
}

impl Zeroize for PasskeyCredential {
    fn zeroize(&mut self) {
        self.credential_id.0.zeroize();
        self.rp_id.zeroize();
        self.rp_name.zeroize();
        self.user_handle.0.zeroize();
        self.user_name.zeroize();
        self.user_display_name.zeroize();
        self.private_key_pkcs8.0.zeroize();
    }
}

impl std::fmt::Debug for PasskeyCredential {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("PasskeyCredential([redacted])")
    }
}

#[derive(Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentMeta {
    pub id: AttachmentId,
    pub name: String,
    pub mime: String,
    pub size: u64,
    pub chunk_size: u32,
    pub key: Blob,
}

impl Zeroize for AttachmentMeta {
    fn zeroize(&mut self) {
        self.name.zeroize();
        self.mime.zeroize();
        self.key.0.zeroize();
    }
}

impl std::fmt::Debug for AttachmentMeta {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("AttachmentMeta([redacted])")
    }
}

impl std::fmt::Debug for EntryData {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("EntryData([redacted])")
    }
}

#[derive(Clone, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, Zeroize)]
#[serde(rename_all = "camelCase", default)]
pub struct CustomField {
    pub name: String,
    pub value: String,
    pub is_hidden: bool,
}

impl std::fmt::Debug for CustomField {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("CustomField([redacted])")
    }
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PastEntry {
    pub modified_at_ms: u64,
    pub data: EntryData,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Group {
    pub name: String,
    pub parent: Option<ItemId>,
    pub modified_at_ms: u64,
}

impl Zeroize for Content {
    fn zeroize(&mut self) {
        match self {
            Self::Entry(entry) => {
                entry.data.zeroize();
                for past in &mut entry.history {
                    past.data.zeroize();
                }
            }
            Self::Group(group) => group.name.zeroize(),
            Self::Deleted { .. } => {}
        }
    }
}

impl Entry {
    #[must_use]
    pub fn new(data: EntryData, group: Option<ItemId>, now_ms: u64) -> Self {
        Self {
            data,
            group,
            created_at_ms: now_ms,
            modified_at_ms: now_ms,
            history: Vec::new(),
        }
    }

    #[must_use]
    pub fn edited(&self, data: EntryData, group: Option<ItemId>, now_ms: u64) -> Self {
        let mut history = self.history.clone();
        if data != self.data {
            history.push(self.as_past());
        }
        Self {
            data,
            group,
            created_at_ms: self.created_at_ms,
            modified_at_ms: now_ms.max(self.modified_at_ms),
            history: newest_past_entries(history),
        }
    }

    pub(super) fn as_past(&self) -> PastEntry {
        PastEntry {
            modified_at_ms: self.modified_at_ms,
            data: self.data.clone(),
        }
    }
}

pub(super) fn newest_past_entries(mut history: Vec<PastEntry>) -> Vec<PastEntry> {
    history.sort();
    history.dedup();
    let surplus = history.len().saturating_sub(MOST_PAST_ENTRIES);
    history.drain(..surplus);
    history
}
