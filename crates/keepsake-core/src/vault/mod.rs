mod record;

use std::collections::{BTreeMap, HashSet};

use keepsake_protocol::wire::{ChangesPage, ItemChange, ItemPush, VaultHeader};
use keepsake_protocol::{Blob, ItemId, VaultId};

pub use self::record::{CachedItem, CachedVersion, EntrySummary, GroupSummary};
use self::record::{Draft, Record, Synced};
use crate::content::{Content, Entry, EntryData, Group, merge, open_item, seal_item};
use crate::error::CoreError;
use crate::header::{
    KdfStrength, VaultKey, create_vault, local_state_tag, verify_header, verify_local_state_tag,
};
use crate::secrets::SecretKey;

pub struct Vault {
    id: VaultId,
    key: VaultKey,
    cursor: u64,
    header_rev: u64,
    records: BTreeMap<ItemId, Record>,
}

impl Vault {
    #[must_use]
    pub fn new(id: VaultId, header_rev: u64, key: VaultKey) -> Self {
        Self {
            id,
            key,
            cursor: 0,
            header_rev,
            records: BTreeMap::new(),
        }
    }

    pub fn load(
        id: VaultId,
        header_rev: u64,
        key: VaultKey,
        cursor: u64,
        items: Vec<CachedItem>,
    ) -> Result<Self, CoreError> {
        let mut vault = Self::new(id, header_rev, key);
        vault.cursor = cursor;
        for item in items {
            let synced = item
                .synced
                .map(|version| vault.opened(item.id, version))
                .transpose()?;
            let mut record = Record {
                synced,
                draft: None,
            };
            if let Some(blob) = item.draft {
                let content = vault.open(item.id, record.next_rev(), &blob)?;
                record.draft = Some(Draft { blob, content });
            }
            vault.records.insert(item.id, record);
        }
        Ok(vault)
    }

    #[must_use]
    pub fn key(&self) -> &VaultKey {
        &self.key
    }

    #[must_use]
    pub fn cursor(&self) -> u64 {
        self.cursor
    }

    #[must_use]
    pub fn header_rev(&self) -> u64 {
        self.header_rev
    }

    pub fn verify_next_header(&self, header: &VaultHeader) -> Result<(), CoreError> {
        if header.rev < self.header_rev {
            return Err(CoreError::RolledBack);
        }
        verify_header(&self.key, self.id, header)
    }

    pub fn adopt_header(&mut self, header: &VaultHeader) -> Result<(), CoreError> {
        self.verify_next_header(header)?;
        self.header_rev = header.rev;
        Ok(())
    }

    #[must_use]
    pub fn state_tag(&self, server: &str, username: &str) -> Blob {
        local_state_tag(
            &self.key,
            self.id,
            server,
            username,
            self.header_rev,
            self.cursor,
        )
    }

    pub fn verify_state_tag(
        &self,
        server: &str,
        username: &str,
        tag: &Blob,
    ) -> Result<(), CoreError> {
        verify_local_state_tag(
            &self.key,
            self.id,
            server,
            username,
            self.header_rev,
            self.cursor,
            tag,
        )
    }

    pub fn contents(&self) -> impl Iterator<Item = (ItemId, &Content)> {
        self.records
            .iter()
            .filter_map(|(id, record)| Some((*id, record.content()?)))
    }

    #[must_use]
    pub fn entries(&self) -> Vec<EntrySummary> {
        let mut entries: Vec<_> = self
            .contents()
            .filter_map(|(id, content)| match content {
                Content::Entry(entry) => Some(EntrySummary::new(id, entry)),
                Content::Group(_) | Content::Deleted { .. } => None,
            })
            .collect();
        entries.sort_by_cached_key(|entry| (entry.title.to_lowercase(), entry.id));
        entries
    }

    #[must_use]
    pub fn groups(&self) -> Vec<GroupSummary> {
        let mut groups: Vec<_> = self
            .contents()
            .filter_map(|(id, content)| match content {
                Content::Group(group) => Some(GroupSummary {
                    id,
                    name: group.name.clone(),
                    parent: group.parent,
                }),
                Content::Entry(_) | Content::Deleted { .. } => None,
            })
            .collect();
        groups.sort_by_cached_key(|group| (group.name.to_lowercase(), group.id));
        groups
    }

    pub fn entry(&self, id: ItemId) -> Result<&Entry, CoreError> {
        match self.content(id) {
            Some(Content::Entry(entry)) => Ok(entry),
            Some(Content::Group(_) | Content::Deleted { .. }) | None => Err(CoreError::MissingItem),
        }
    }

    pub fn save_entry(
        &mut self,
        id: ItemId,
        data: EntryData,
        group: Option<ItemId>,
        now_ms: u64,
    ) -> Result<CachedItem, CoreError> {
        let entry = match self.content(id) {
            Some(Content::Entry(entry)) => entry.edited(data, group, now_ms),
            None => Entry::new(data, group, now_ms),
            Some(Content::Group(_) | Content::Deleted { .. }) => {
                return Err(CoreError::MissingItem);
            }
        };
        self.draft(id, Content::Entry(Box::new(entry)))
    }

    pub fn save_group(
        &mut self,
        id: ItemId,
        name: String,
        parent: Option<ItemId>,
        now_ms: u64,
    ) -> Result<CachedItem, CoreError> {
        match self.content(id) {
            Some(Content::Group(_)) | None => {}
            Some(Content::Entry(_) | Content::Deleted { .. }) => {
                return Err(CoreError::MissingItem);
            }
        }
        let group = Group {
            name,
            parent,
            modified_at_ms: now_ms,
        };
        self.draft(id, Content::Group(group))
    }

    pub fn delete(&mut self, id: ItemId, now_ms: u64) -> Result<CachedItem, CoreError> {
        match self.content(id) {
            Some(Content::Entry(_) | Content::Group(_)) => self.draft(
                id,
                Content::Deleted {
                    deleted_at_ms: now_ms,
                },
            ),
            Some(Content::Deleted { .. }) | None => Err(CoreError::MissingItem),
        }
    }

    pub fn import(&mut self, items: Vec<(ItemId, Content)>) -> Result<Vec<CachedItem>, CoreError> {
        for (id, content) in &items {
            if self.records.contains_key(id) {
                return Err(CoreError::MissingItem);
            }
            seal_item(&self.key, self.id, *id, 1, content)?;
        }
        items
            .into_iter()
            .map(|(id, content)| self.draft(id, content))
            .collect()
    }

    #[must_use]
    pub fn pushes(&self) -> Vec<ItemPush> {
        self.records
            .iter()
            .filter_map(|(id, record)| {
                let draft = record.draft.as_ref()?;
                Some(ItemPush {
                    id: *id,
                    rev: record.next_rev(),
                    blob: draft.blob.clone(),
                })
            })
            .collect()
    }

    pub fn accepted(&mut self, push: &ItemPush) -> Result<CachedItem, CoreError> {
        let record = self.records.get(&push.id).ok_or(CoreError::MissingItem)?;
        if record.next_rev() != push.rev {
            return Ok(record.cached(push.id));
        }
        let version = CachedVersion {
            rev: push.rev,
            blob: push.blob.clone(),
        };
        let synced = self.opened(push.id, version)?;
        let newer = record
            .draft
            .as_ref()
            .filter(|draft| draft.blob != push.blob)
            .map(|draft| draft.content.clone());
        self.store(push.id, synced, newer)
    }

    pub fn apply_page(&mut self, page: &ChangesPage) -> Result<Vec<CachedItem>, CoreError> {
        if page.latest_seq < self.cursor || page.header_rev < self.header_rev {
            return Err(CoreError::RolledBack);
        }
        let mut next_cursor = self.cursor;
        let mut seen = HashSet::with_capacity(page.items.len());
        let mut staged = Vec::with_capacity(page.items.len());
        for change in &page.items {
            if change.seq <= next_cursor || change.seq > page.latest_seq {
                return Err(CoreError::RolledBack);
            }
            if change.rev == 0 || !seen.insert(change.id) {
                return Err(CoreError::Tampered { item: change.id });
            }
            staged.push((change.id, self.stage(change)?));
            next_cursor = change.seq;
        }
        if let Some(expected_next) = page.next_cursor {
            let last_seq = page.items.last().map(|item| item.seq);
            if last_seq != Some(expected_next) || expected_next >= page.latest_seq {
                return Err(CoreError::RolledBack);
            }
        }
        let mut changed = Vec::with_capacity(staged.len());
        for (id, update) in staged {
            let cached = match update {
                Staged::Unchanged => self
                    .records
                    .get(&id)
                    .expect("an unchanged item was just read from records")
                    .cached(id),
                Staged::Replace(record) => {
                    let record = *record;
                    let cached = record.cached(id);
                    self.records.insert(id, record);
                    cached
                }
            };
            changed.push(cached);
        }
        self.cursor = next_cursor;
        Ok(changed)
    }

    fn stage(&self, change: &ItemChange) -> Result<Staged, CoreError> {
        let id = change.id;
        let known = self.records.get(&id);
        if let Some(synced) = known.and_then(|record| record.synced.as_ref()) {
            if change.rev < synced.rev {
                return Err(CoreError::RolledBack);
            }
            if change.rev == synced.rev {
                return if change.blob == synced.blob {
                    Ok(Staged::Unchanged)
                } else {
                    Err(CoreError::Tampered { item: id })
                };
            }
        }
        let incoming = self.open(id, change.rev, &change.blob)?;
        let merged = known.and_then(|record| {
            let base = record.synced.as_ref().map(|synced| &synced.content);
            let merged = merge(base, &record.draft.as_ref()?.content, &incoming);
            (merged != incoming).then_some(merged)
        });
        let synced = Synced {
            rev: change.rev,
            blob: change.blob.clone(),
            content: incoming,
        };
        let draft = merged
            .map(|content| {
                seal_item(&self.key, self.id, id, synced.rev + 1, &content)
                    .map(|blob| Draft { blob, content })
            })
            .transpose()?;
        Ok(Staged::Replace(Box::new(Record {
            synced: Some(synced),
            draft,
        })))
    }

    fn store(
        &mut self,
        id: ItemId,
        synced: Synced,
        newer: Option<Content>,
    ) -> Result<CachedItem, CoreError> {
        let draft = newer
            .map(|content| {
                seal_item(&self.key, self.id, id, synced.rev + 1, &content)
                    .map(|blob| Draft { blob, content })
            })
            .transpose()?;
        let record = Record {
            synced: Some(synced),
            draft,
        };
        let cached = record.cached(id);
        self.records.insert(id, record);
        Ok(cached)
    }

    fn draft(&mut self, id: ItemId, content: Content) -> Result<CachedItem, CoreError> {
        let next_rev = self.records.get(&id).map_or(1, Record::next_rev);
        let blob = seal_item(&self.key, self.id, id, next_rev, &content)?;
        let record = self.records.entry(id).or_default();
        record.draft = Some(Draft { blob, content });
        Ok(record.cached(id))
    }

    pub fn rotate(
        &self,
        new_master_password: &str,
        new_secret_key: &SecretKey,
        strength: KdfStrength,
    ) -> Result<RotatedVault, CoreError> {
        rotate_contents(
            self.contents(),
            new_master_password,
            new_secret_key,
            strength,
        )
    }

    fn content(&self, id: ItemId) -> Option<&Content> {
        self.records.get(&id).and_then(Record::content)
    }

    fn opened(&self, id: ItemId, version: CachedVersion) -> Result<Synced, CoreError> {
        let content = self.open(id, version.rev, &version.blob)?;
        Ok(Synced {
            rev: version.rev,
            blob: version.blob,
            content,
        })
    }

    fn open(&self, id: ItemId, rev: u64, blob: &Blob) -> Result<Content, CoreError> {
        open_item(&self.key, self.id, id, rev, blob)
    }
}

pub struct RotatedVault {
    pub header: VaultHeader,
    pub key: VaultKey,
    pub pushes: Vec<ItemPush>,
    pub cached: Vec<CachedItem>,
}

pub fn rotate_contents<'vault>(
    contents: impl IntoIterator<Item = (ItemId, &'vault Content)>,
    new_master_password: &str,
    new_secret_key: &SecretKey,
    strength: KdfStrength,
) -> Result<RotatedVault, CoreError> {
    let (header, key) = create_vault(new_master_password, new_secret_key, strength)?;
    let mut pushes = Vec::new();
    let mut cached = Vec::new();
    for (id, content) in contents {
        if matches!(content, Content::Deleted { .. }) {
            continue;
        }
        let blob = seal_item(&key, header.vault_id, id, 1, content)?;
        pushes.push(ItemPush {
            id,
            rev: 1,
            blob: blob.clone(),
        });
        cached.push(CachedItem {
            id,
            synced: Some(CachedVersion { rev: 1, blob }),
            draft: None,
        });
    }
    Ok(RotatedVault {
        header,
        key,
        pushes,
        cached,
    })
}

enum Staged {
    Unchanged,
    Replace(Box<Record>),
}
