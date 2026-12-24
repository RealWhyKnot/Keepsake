use std::collections::{BTreeMap, HashMap};

use keepass::DatabaseKey;
use keepass::config::{DatabaseConfig, InnerCipherConfig, KdfConfig, OuterCipherConfig};
use keepass::db::{Database, Entry as FileEntry, GroupId, GroupMut, Value, fields};
use keepsake_protocol::ItemId;

use super::{
    EXTRA_URL_PREFIX, KPEX_PASSKEY_CREDENTIAL_ID, KPEX_PASSKEY_PRIVATE_KEY_PEM,
    KPEX_PASSKEY_RELYING_PARTY, KPEX_PASSKEY_USER_HANDLE, KPEX_PASSKEY_USERNAME,
};
use crate::content::{Content, EntryData, Group};
use crate::error::CoreError;
use crate::passkey::passkey_to_pem;
use crate::secrets::check_master_password;

const EXPORT_PASSES: u64 = 4;
const EXPORT_MEMORY_BYTES: u64 = 134_217_728;
const EXPORT_LANES: u32 = 1;

pub fn export_kdbx<'vault>(
    contents: impl Iterator<Item = (ItemId, &'vault Content)>,
    file_password: &str,
) -> Result<Vec<u8>, CoreError> {
    check_master_password(file_password)?;
    let mut groups = BTreeMap::new();
    let mut entries = Vec::new();
    for (id, content) in contents {
        match content {
            Content::Entry(entry) => entries.push(entry),
            Content::Group(group) => {
                groups.insert(id, group);
            }
            Content::Deleted { .. } => {}
        }
    }
    let mut database = Database::with_config(export_config());
    database.meta.database_name = Some("Keepsake".to_owned());
    let placed = place_groups(&mut database, groups);
    for entry in entries {
        let parent = entry.group.and_then(|group| placed.get(&group).copied());
        export_data(&mut home(&mut database, parent).add_entry(), &entry.data);
    }
    let mut file = Vec::new();
    let key = DatabaseKey::new().with_password(file_password);
    database
        .save(&mut file, key)
        .map_err(|error| CoreError::KeePassFile {
            reason: error.to_string(),
        })?;
    Ok(file)
}

fn export_config() -> DatabaseConfig {
    let mut config = DatabaseConfig::default();
    config.outer_cipher_config = OuterCipherConfig::ChaCha20;
    config.inner_cipher_config = InnerCipherConfig::ChaCha20;
    let (KdfConfig::Argon2 { version, .. } | KdfConfig::Argon2id { version, .. }) =
        config.kdf_config
    else {
        unreachable!("keepass default KDF is Argon2");
    };
    config.kdf_config = KdfConfig::Argon2id {
        iterations: EXPORT_PASSES,
        memory: EXPORT_MEMORY_BYTES,
        parallelism: EXPORT_LANES,
        version,
    };
    config
}

fn home(database: &mut Database, parent: Option<GroupId>) -> GroupMut<'_> {
    let id = parent.unwrap_or_else(|| database.root().id());
    database
        .group_mut(id)
        .expect("groups are never removed while exporting")
}

fn place_groups(
    database: &mut Database,
    mut waiting: BTreeMap<ItemId, &Group>,
) -> HashMap<ItemId, GroupId> {
    let mut placed = HashMap::with_capacity(waiting.len());
    while let Some((id, group)) = take_next(&mut waiting) {
        let parent = group.parent.and_then(|parent| placed.get(&parent).copied());
        let mut parent = home(database, parent);
        let mut exported = parent.add_group();
        exported.name.clone_from(&group.name);
        placed.insert(id, exported.id());
    }
    placed
}

fn take_next<'vault>(
    waiting: &mut BTreeMap<ItemId, &'vault Group>,
) -> Option<(ItemId, &'vault Group)> {
    let is_ready = |group: &Group| {
        group
            .parent
            .is_none_or(|parent| !waiting.contains_key(&parent))
    };
    let id = waiting
        .iter()
        .find(|(_, group)| is_ready(group))
        .or_else(|| waiting.iter().next())
        .map(|(id, _)| *id)?;
    waiting.remove_entry(&id)
}

fn export_data(exported: &mut FileEntry, data: &EntryData) {
    exported.set_unprotected(fields::TITLE, &data.title);
    exported.set_unprotected(fields::USERNAME, &data.username);
    exported.set_protected(fields::PASSWORD, &data.password);
    exported.set_unprotected(fields::NOTES, &data.notes);
    for (position, url) in data.urls.iter().enumerate() {
        let name = match position {
            0 => fields::URL.to_owned(),
            1 => EXTRA_URL_PREFIX.to_owned(),
            _ => format!("{EXTRA_URL_PREFIX}_{}", position - 1),
        };
        exported.set_unprotected(name, url);
    }
    if !data.otp.is_empty() {
        exported.set_protected(fields::OTP, &data.otp);
    }
    for field in &data.custom {
        let value = if field.is_hidden {
            Value::protected(field.value.clone())
        } else {
            Value::unprotected(field.value.clone())
        };
        exported.set(&field.name, value);
    }
    if let Some(passkey) = data.passkeys.first()
        && let Some(pem) = passkey_to_pem(&passkey.private_key_pkcs8.0)
    {
        exported.set_unprotected(KPEX_PASSKEY_CREDENTIAL_ID, passkey.credential_id.to_text());
        exported.set_protected(KPEX_PASSKEY_PRIVATE_KEY_PEM, pem.as_str());
        exported.set_unprotected(KPEX_PASSKEY_RELYING_PARTY, &passkey.rp_id);
        exported.set_unprotected(KPEX_PASSKEY_USERNAME, &passkey.user_name);
        exported.set_unprotected(KPEX_PASSKEY_USER_HANDLE, passkey.user_handle.to_text());
    }
    exported.tags.clone_from(&data.tags);
}
