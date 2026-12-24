use std::collections::{BTreeMap, HashMap, HashSet};

use keepass::DatabaseKey;
use keepass::db::{Database, Entry as FileEntry, GroupId, fields};
use keepsake_protocol::ItemId;
use serde::Serialize;

use super::{
    EXTRA_URL_PREFIX, KPEX_PASSKEY_CREDENTIAL_ID, KPEX_PASSKEY_PRIVATE_KEY_PEM,
    KPEX_PASSKEY_RELYING_PARTY, KPEX_PASSKEY_USER_HANDLE, KPEX_PASSKEY_USERNAME,
};
use crate::content::{Content, CustomField, Entry, EntryData, Group, PasskeyCredential, PastEntry};
use crate::error::CoreError;
use crate::passkey::passkey_from_pem;
use keepsake_protocol::Blob;

const EXPIRES_FIELD: &str = "Expires";

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportReport {
    pub entries: usize,
    pub groups: usize,
    pub skipped_attachments: usize,
    pub skipped_in_recycle_bin: usize,
}

pub fn import_kdbx(
    file: &[u8],
    file_password: &str,
    now_ms: u64,
) -> Result<(Vec<(ItemId, Content)>, ImportReport), CoreError> {
    let key = DatabaseKey::new().with_password(file_password);
    let database = Database::parse(file, key).map_err(|error| CoreError::KeePassFile {
        reason: error.to_string(),
    })?;
    let mut binned = HashSet::new();
    if let Some(bin) = database.recycle_bin() {
        collect_groups(&database, bin.id(), &mut binned);
    }
    let root = database.root().id();
    let ids: HashMap<GroupId, ItemId> = database
        .iter_all_groups()
        .map(|group| group.id())
        .filter(|id| *id != root && !binned.contains(id))
        .map(|id| (id, ItemId::random()))
        .collect();

    let mut report = ImportReport::default();
    let mut items = Vec::new();
    for group in database.iter_all_groups() {
        let Some(id) = ids.get(&group.id()) else {
            continue;
        };
        let parent = group.parent().map(|parent| parent.id());
        let content = Group {
            name: group.name.clone(),
            parent: parent.and_then(|parent| ids.get(&parent).copied()),
            modified_at_ms: now_ms,
        };
        items.push((*id, Content::Group(content)));
        report.groups += 1;
    }
    for entry in database.iter_all_entries() {
        let parent = entry.parent().id();
        if binned.contains(&parent) {
            report.skipped_in_recycle_bin += 1;
            continue;
        }
        report.skipped_attachments += entry.attachments().count();
        let content = imported_entry(&entry, ids.get(&parent).copied(), now_ms);
        items.push((ItemId::random(), Content::Entry(Box::new(content))));
        report.entries += 1;
    }
    Ok((items, report))
}

fn collect_groups(database: &Database, root: GroupId, found: &mut HashSet<GroupId>) {
    let mut children: HashMap<GroupId, Vec<GroupId>> = HashMap::new();
    for group in database.iter_all_groups() {
        if let Some(parent) = group.parent() {
            children.entry(parent.id()).or_default().push(group.id());
        }
    }
    let mut pending = vec![root];
    while let Some(id) = pending.pop() {
        if found.insert(id)
            && let Some(kids) = children.get(&id)
        {
            pending.extend(kids.iter().copied());
        }
    }
}

fn imported_entry(entry: &FileEntry, group: Option<ItemId>, now_ms: u64) -> Entry {
    let modified_at_ms = modified_ms(entry).unwrap_or(now_ms);
    let history = entry
        .history
        .iter()
        .flat_map(keepass::db::History::get_entries)
        .map(|past| PastEntry {
            modified_at_ms: modified_ms(past).unwrap_or(modified_at_ms),
            data: imported_data(past),
        })
        .collect();
    let created_at_ms = entry
        .times
        .creation
        .and_then(|time| u64::try_from(time.and_utc().timestamp_millis()).ok())
        .unwrap_or(modified_at_ms);
    Entry {
        data: imported_data(entry),
        group,
        created_at_ms,
        modified_at_ms,
        history,
    }
}

fn modified_ms(entry: &FileEntry) -> Option<u64> {
    let time = entry.times.last_modification?;
    u64::try_from(time.and_utc().timestamp_millis()).ok()
}

fn extract_passkey(entry: &FileEntry, modified_at_ms: u64) -> Option<PasskeyCredential> {
    let cred_text = entry.get(KPEX_PASSKEY_CREDENTIAL_ID)?;
    let pem_text = entry.get(KPEX_PASSKEY_PRIVATE_KEY_PEM)?;
    let rp_id = entry
        .get(KPEX_PASSKEY_RELYING_PARTY)?
        .trim()
        .to_ascii_lowercase();
    if rp_id.is_empty() {
        return None;
    }
    let credential_id = Blob::from_text(cred_text)?;
    let private_key_pkcs8 = passkey_from_pem(pem_text)?;
    let user_name = entry
        .get(KPEX_PASSKEY_USERNAME)
        .unwrap_or_default()
        .to_owned();
    let user_handle = entry
        .get(KPEX_PASSKEY_USER_HANDLE)
        .and_then(Blob::from_text)
        .unwrap_or_else(|| Blob(Vec::new()));
    Some(PasskeyCredential {
        credential_id,
        rp_id: rp_id.clone(),
        rp_name: rp_id,
        user_handle,
        user_name: user_name.clone(),
        user_display_name: user_name,
        private_key_pkcs8: Blob(private_key_pkcs8),
        sign_count: 0,
        created_at_ms: modified_at_ms,
    })
}

fn is_kpex_passkey_field(name: &str) -> bool {
    matches!(
        name,
        KPEX_PASSKEY_CREDENTIAL_ID
            | KPEX_PASSKEY_PRIVATE_KEY_PEM
            | KPEX_PASSKEY_RELYING_PARTY
            | KPEX_PASSKEY_USERNAME
            | KPEX_PASSKEY_USER_HANDLE
    )
}

fn imported_data(entry: &FileEntry) -> EntryData {
    let text = |name: &str| entry.get(name).unwrap_or_default().to_owned();
    let passkeys: Vec<PasskeyCredential> = extract_passkey(entry, modified_ms(entry).unwrap_or(0))
        .into_iter()
        .collect();
    let has_passkey = !passkeys.is_empty();
    let others: BTreeMap<_, _> = entry
        .fields
        .iter()
        .filter(|(name, _)| {
            !fields::KNOWN_FIELDS.contains(&name.as_str())
                && name.as_str() != fields::OTP
                && !(has_passkey && is_kpex_passkey_field(name.as_str()))
        })
        .collect();
    let mut urls: Vec<String> = entry.get_url().map(str::to_owned).into_iter().collect();
    let mut custom = Vec::new();
    for (name, value) in others {
        if name.starts_with(EXTRA_URL_PREFIX) {
            urls.push(value.get().clone());
        } else {
            custom.push(CustomField {
                name: name.clone(),
                value: value.get().clone(),
                is_hidden: value.is_protected(),
            });
        }
    }
    if entry.times.expires == Some(true) {
        custom.push(CustomField {
            name: EXPIRES_FIELD.to_owned(),
            value: entry.times.expiry.to_string(),
            is_hidden: false,
        });
    }
    urls.retain(|url| !url.is_empty());
    EntryData {
        title: text(fields::TITLE),
        username: text(fields::USERNAME),
        password: text(fields::PASSWORD),
        urls,
        notes: text(fields::NOTES),
        otp: text(fields::OTP),
        tags: entry.tags.clone(),
        custom,
        attachments: Vec::new(),
        passkeys,
    }
}
