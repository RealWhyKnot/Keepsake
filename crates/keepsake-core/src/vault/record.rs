use keepsake_protocol::{Blob, ItemId};
use serde::{Deserialize, Serialize};
use zeroize::Zeroize;

use crate::content::{Content, Entry};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedVersion {
    pub rev: u64,
    pub blob: Blob,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedItem {
    pub id: ItemId,
    pub synced: Option<CachedVersion>,
    pub draft: Option<Blob>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntrySummary {
    pub id: ItemId,
    pub title: String,
    pub username: String,
    pub urls: Vec<String>,
    pub tags: Vec<String>,
    pub group: Option<ItemId>,
    pub modified_at_ms: u64,
    pub has_password: bool,
    pub has_otp: bool,
}

impl EntrySummary {
    pub(super) fn new(id: ItemId, entry: &Entry) -> Self {
        Self {
            id,
            title: entry.data.title.clone(),
            username: entry.data.username.clone(),
            urls: entry.data.urls.clone(),
            tags: entry.data.tags.clone(),
            group: entry.group,
            modified_at_ms: entry.modified_at_ms,
            has_password: !entry.data.password.is_empty(),
            has_otp: !entry.data.otp.is_empty(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupSummary {
    pub id: ItemId,
    pub name: String,
    pub parent: Option<ItemId>,
}

pub(super) struct Synced {
    pub(super) rev: u64,
    pub(super) blob: Blob,
    pub(super) content: Content,
}

pub(super) struct Draft {
    pub(super) blob: Blob,
    pub(super) content: Content,
}

impl Drop for Synced {
    fn drop(&mut self) {
        self.content.zeroize();
    }
}

impl Drop for Draft {
    fn drop(&mut self) {
        self.content.zeroize();
    }
}

#[derive(Default)]
pub(super) struct Record {
    pub(super) synced: Option<Synced>,
    pub(super) draft: Option<Draft>,
}

impl Record {
    pub(super) fn content(&self) -> Option<&Content> {
        match (&self.draft, &self.synced) {
            (Some(draft), _) => Some(&draft.content),
            (None, Some(synced)) => Some(&synced.content),
            (None, None) => None,
        }
    }

    pub(super) fn next_rev(&self) -> u64 {
        self.synced.as_ref().map_or(1, |synced| synced.rev + 1)
    }

    pub(super) fn cached(&self, id: ItemId) -> CachedItem {
        CachedItem {
            id,
            synced: self.synced.as_ref().map(|synced| CachedVersion {
                rev: synced.rev,
                blob: synced.blob.clone(),
            }),
            draft: self.draft.as_ref().map(|draft| draft.blob.clone()),
        }
    }
}
