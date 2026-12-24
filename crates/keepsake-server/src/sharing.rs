use std::collections::HashSet;

use keepsake_protocol::wire::{
    AccountKeysRequest, AccountKeysResponse, AddSharedMemberRequest, ChangesPage,
    CreateSharedVaultRequest, ItemChange, ItemPush, LARGEST_ITEM_BYTES, LARGEST_PAGE_BYTES,
    LARGEST_PAGE_ITEMS, PushResponse, RotateSharedVaultRequest, RotateSharedVaultResponse,
    SharedMemberEnvelope, SharedMemberSummary, SharedRole, SharedVaultSummary,
    SharedVaultsResponse, UserPublicKeysResponse,
};
use keepsake_protocol::{Blob, ItemId, PUBLIC_KEY_BYTES, VaultId, is_valid_public_key};
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};

use crate::db::DbError;
use crate::error::ApiError;

const MOST_SHARED_VAULTS_PER_USER: usize = 50;
const MOST_MEMBERS_PER_VAULT: usize = 100;
const MOST_SHARED_ITEMS: u64 = 50_000;
const MOST_SHARED_BYTES: u64 = 536_870_912;
const LARGEST_NAME_BLOB: usize = 1024;
const LARGEST_SEALED_PRIVATE: usize = 512;
const WRAPPED_KEY_BYTES: usize = 72;
const SIGNATURE_BYTES: usize = 64;

fn validate_key_blob(blob: &Blob, field: &'static str) -> Result<[u8; PUBLIC_KEY_BYTES], ApiError> {
    blob.to_array().ok_or(ApiError::Invalid {
        field,
        detail: "Public keys must be 32 bytes.",
    })
}

fn validate_signing_key(blob: &Blob, field: &'static str) -> Result<(), ApiError> {
    let key = validate_key_blob(blob, field)?;
    if !is_valid_public_key(&key) {
        return Err(ApiError::Invalid {
            field,
            detail: "The signing key must be a valid Ed25519 public key.",
        });
    }
    Ok(())
}

fn validate_envelope(envelope: &SharedMemberEnvelope, expected_epoch: u64) -> Result<(), ApiError> {
    if envelope.epoch != expected_epoch {
        return Err(ApiError::Invalid {
            field: "epoch",
            detail: "Every member envelope must match the vault epoch.",
        });
    }
    let _ = validate_key_blob(&envelope.ephemeral_public, "ephemeralPublic")?;
    validate_signing_key(&envelope.sender_signing_public, "senderSigningPublic")?;
    if envelope.wrapped_key.0.len() != WRAPPED_KEY_BYTES
        || envelope.signature.0.len() != SIGNATURE_BYTES
    {
        return Err(ApiError::Invalid {
            field: "envelope",
            detail: "The member key envelope is malformed.",
        });
    }
    Ok(())
}

pub(crate) fn read_account_keys(
    connection: &Connection,
    user_id: i64,
) -> Result<AccountKeysResponse, ApiError> {
    connection
        .query_row(
            "SELECT u.username, k.exchange_public, k.signing_public, k.sealed_private
             FROM account_keys k JOIN users u ON u.id = k.user_id
             WHERE k.user_id = ?1",
            params![user_id],
            |row| {
                Ok(AccountKeysResponse {
                    username: row.get(0)?,
                    exchange_public: Blob(row.get(1)?),
                    signing_public: Blob(row.get(2)?),
                    sealed_private: Blob(row.get(3)?),
                })
            },
        )
        .optional()?
        .ok_or(ApiError::NotFound)
}

pub(crate) fn write_account_keys(
    connection: &mut Connection,
    user_id: i64,
    request: &AccountKeysRequest,
    now_ms: u64,
) -> Result<(), ApiError> {
    let _ = validate_key_blob(&request.exchange_public, "exchangePublic")?;
    validate_signing_key(&request.signing_public, "signingPublic")?;
    if request.sealed_private.0.is_empty()
        || request.sealed_private.0.len() > LARGEST_SEALED_PRIVATE
    {
        return Err(ApiError::Invalid {
            field: "sealedPrivate",
            detail: "The encrypted sharing key has an invalid size.",
        });
    }
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let existing: Option<(Vec<u8>, Vec<u8>)> = transaction
        .query_row(
            "SELECT exchange_public, signing_public FROM account_keys WHERE user_id = ?1",
            params![user_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    if let Some((exchange, signing)) = existing {
        if exchange == request.exchange_public.0 && signing == request.signing_public.0 {
            transaction.execute(
                "UPDATE account_keys SET sealed_private = ?2 WHERE user_id = ?1",
                params![user_id, request.sealed_private.0.as_slice()],
            )?;
            transaction.commit()?;
            return Ok(());
        }
        return Err(ApiError::Outdated);
    }
    transaction.execute(
        "INSERT INTO account_keys (user_id, exchange_public, signing_public, sealed_private, created_at_ms)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            user_id,
            request.exchange_public.0.as_slice(),
            request.signing_public.0.as_slice(),
            request.sealed_private.0.as_slice(),
            now_ms
        ],
    )?;
    transaction.commit()?;
    Ok(())
}

pub(crate) fn read_user_public_keys(
    connection: &Connection,
    username: &str,
) -> Result<UserPublicKeysResponse, ApiError> {
    let lowered = username.to_ascii_lowercase();
    connection
        .query_row(
            "SELECT u.username, k.exchange_public, k.signing_public
             FROM account_keys k JOIN users u ON u.id = k.user_id
             WHERE u.username = ?1",
            params![lowered],
            |row| {
                Ok(UserPublicKeysResponse {
                    username: row.get(0)?,
                    exchange_public: Blob(row.get(1)?),
                    signing_public: Blob(row.get(2)?),
                })
            },
        )
        .optional()?
        .ok_or(ApiError::NotFound)
}

fn username_of(connection: &Connection, user_id: i64) -> Result<String, ApiError> {
    connection
        .query_row(
            "SELECT username FROM users WHERE id = ?1",
            params![user_id],
            |row| row.get(0),
        )
        .optional()?
        .ok_or(ApiError::SignedOut)
}

fn user_id_with_keys(connection: &Connection, username: &str) -> Result<i64, ApiError> {
    let lowered = username.to_ascii_lowercase();
    connection
        .query_row(
            "SELECT u.id FROM users u JOIN account_keys k ON k.user_id = u.id WHERE u.username = ?1",
            params![lowered],
            |row| row.get(0),
        )
        .optional()?
        .ok_or(ApiError::Invalid {
            field: "username",
            detail: "That user hasn't enabled sharing yet or doesn't exist.",
        })
}

fn member_role(
    connection: &Connection,
    vault_id: VaultId,
    user_id: i64,
) -> Result<SharedRole, ApiError> {
    let text: String = connection
        .query_row(
            "SELECT role FROM shared_members WHERE vault_id = ?1 AND user_id = ?2",
            params![vault_id.as_bytes(), user_id],
            |row| row.get(0),
        )
        .optional()?
        .ok_or(ApiError::NotFound)?;
    SharedRole::from_db(&text).ok_or_else(|| DbError::Corrupt("a shared vault role").into())
}

fn insert_member(
    transaction: &Transaction<'_>,
    vault_id: VaultId,
    member_user_id: i64,
    envelope: &SharedMemberEnvelope,
    now_ms: u64,
) -> Result<(), ApiError> {
    transaction.execute(
        "INSERT INTO shared_members (
           vault_id, user_id, role, epoch, sender_username, sender_signing_public,
           ephemeral_public, wrapped_key, signature, added_at_ms
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            vault_id.as_bytes(),
            member_user_id,
            envelope.role.as_str(),
            envelope.epoch,
            envelope.sender_username,
            envelope.sender_signing_public.0.as_slice(),
            envelope.ephemeral_public.0.as_slice(),
            envelope.wrapped_key.0.as_slice(),
            envelope.signature.0.as_slice(),
            now_ms
        ],
    )?;
    Ok(())
}

pub(crate) fn create_shared_vault(
    connection: &mut Connection,
    user_id: i64,
    request: &CreateSharedVaultRequest,
    now_ms: u64,
) -> Result<(), ApiError> {
    if request.name_blob.0.is_empty() || request.name_blob.0.len() > LARGEST_NAME_BLOB {
        return Err(ApiError::Invalid {
            field: "nameBlob",
            detail: "The shared vault name is missing or too long.",
        });
    }
    if request.members.is_empty() || request.members.len() > MOST_MEMBERS_PER_VAULT {
        return Err(ApiError::Invalid {
            field: "members",
            detail: "A shared vault needs 1 to 100 members.",
        });
    }
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let caller_name = username_of(&transaction, user_id)?;
    let vault_count: usize = transaction.query_row(
        "SELECT count(*) FROM shared_members WHERE user_id = ?1",
        params![user_id],
        |row| row.get(0),
    )?;
    if vault_count >= MOST_SHARED_VAULTS_PER_USER {
        return Err(ApiError::VaultFull);
    }
    let mut seen = HashSet::with_capacity(request.members.len());
    let mut has_caller_owner = false;
    let mut resolved = Vec::with_capacity(request.members.len());
    for envelope in &request.members {
        validate_envelope(envelope, 1)?;
        let member_id = user_id_with_keys(&transaction, &envelope.username)?;
        if !seen.insert(member_id) {
            return Err(ApiError::Invalid {
                field: "members",
                detail: "Each member can only be listed once.",
            });
        }
        if member_id == user_id && envelope.role == SharedRole::Owner {
            has_caller_owner = true;
        }
        if envelope.sender_username != caller_name {
            return Err(ApiError::Invalid {
                field: "senderUsername",
                detail: "Initial envelopes must be signed by the vault creator.",
            });
        }
        resolved.push((member_id, envelope));
    }
    if !has_caller_owner {
        return Err(ApiError::Invalid {
            field: "members",
            detail: "The creator must be an owner of the shared vault.",
        });
    }
    transaction.execute(
        "INSERT INTO shared_vaults (id, epoch, name_blob, latest_seq, item_count, stored_bytes, created_at_ms)
         VALUES (?1, 1, ?2, 0, 0, 0, ?3)",
        params![request.vault_id.as_bytes(), request.name_blob.0.as_slice(), now_ms],
    )?;
    for (member_id, envelope) in resolved {
        insert_member(&transaction, request.vault_id, member_id, envelope, now_ms)?;
    }
    transaction.commit()?;
    Ok(())
}

fn load_vault_members(
    connection: &Connection,
    vault_id: VaultId,
) -> Result<Vec<SharedMemberSummary>, ApiError> {
    let mut query = connection.prepare_cached(
        "SELECT u.username, m.role, k.exchange_public, k.signing_public
         FROM shared_members m
         JOIN users u ON u.id = m.user_id
         JOIN account_keys k ON k.user_id = m.user_id
         WHERE m.vault_id = ?1
         ORDER BY u.username",
    )?;
    let rows = query.query_map(params![vault_id.as_bytes()], |row| {
        let role_text: String = row.get(1)?;
        Ok((
            row.get::<_, String>(0)?,
            role_text,
            Blob(row.get(2)?),
            Blob(row.get(3)?),
        ))
    })?;
    let mut members = Vec::new();
    for row in rows {
        let (username, role_text, exchange_public, signing_public) = row?;
        let role =
            SharedRole::from_db(&role_text).ok_or(DbError::Corrupt("a shared vault role"))?;
        members.push(SharedMemberSummary {
            username,
            role,
            exchange_public,
            signing_public,
        });
    }
    Ok(members)
}

pub(crate) fn list_shared_vaults(
    connection: &Connection,
    user_id: i64,
) -> Result<SharedVaultsResponse, ApiError> {
    let caller_name = username_of(connection, user_id)?;
    let mut query = connection.prepare_cached(
        "SELECT v.id, v.epoch, v.name_blob, v.latest_seq,
                m.role, m.epoch, m.sender_username, m.sender_signing_public,
                m.ephemeral_public, m.wrapped_key, m.signature
         FROM shared_members m
         JOIN shared_vaults v ON v.id = m.vault_id
         WHERE m.user_id = ?1
         ORDER BY v.created_at_ms",
    )?;
    let rows = query.query_map(params![user_id], |row| {
        Ok((
            VaultId::from_bytes(row.get(0)?),
            row.get::<_, u64>(1)?,
            Blob(row.get(2)?),
            row.get::<_, u64>(3)?,
            row.get::<_, String>(4)?,
            row.get::<_, u64>(5)?,
            row.get::<_, String>(6)?,
            Blob(row.get(7)?),
            Blob(row.get(8)?),
            Blob(row.get(9)?),
            Blob(row.get(10)?),
        ))
    })?;
    let mut vaults = Vec::new();
    for row in rows {
        let (
            vault_id,
            epoch,
            name_blob,
            latest_seq,
            role_text,
            env_epoch,
            sender_username,
            sender_signing_public,
            ephemeral_public,
            wrapped_key,
            signature,
        ) = row?;
        let role =
            SharedRole::from_db(&role_text).ok_or(DbError::Corrupt("a shared vault role"))?;
        let members = load_vault_members(connection, vault_id)?;
        vaults.push(SharedVaultSummary {
            vault_id,
            epoch,
            role,
            name_blob,
            latest_seq,
            envelope: SharedMemberEnvelope {
                username: caller_name.clone(),
                role,
                epoch: env_epoch,
                sender_username,
                sender_signing_public,
                ephemeral_public,
                wrapped_key,
                signature,
            },
            members,
        });
    }
    Ok(SharedVaultsResponse { vaults })
}

pub(crate) fn read_shared_changes(
    connection: &mut Connection,
    user_id: i64,
    vault_id: VaultId,
    cursor: u64,
) -> Result<ChangesPage, ApiError> {
    let transaction = connection.transaction()?;
    let _ = member_role(&transaction, vault_id, user_id)?;
    let (latest_seq, epoch): (u64, u64) = transaction
        .query_row(
            "SELECT latest_seq, epoch FROM shared_vaults WHERE id = ?1",
            params![vault_id.as_bytes()],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?
        .ok_or(ApiError::NotFound)?;
    let mut query = transaction.prepare_cached(
        "SELECT id, rev, seq, blob FROM shared_items WHERE vault_id = ?1 AND seq > ?2 ORDER BY seq",
    )?;
    let mut rows = query.query(params![
        vault_id.as_bytes(),
        i64::try_from(cursor).unwrap_or(i64::MAX)
    ])?;
    let mut items: Vec<ItemChange> = Vec::new();
    let mut page_bytes = 0;
    let mut next_cursor = None;
    while let Some(row) = rows.next()? {
        let change = ItemChange {
            id: ItemId::from_bytes(row.get(0)?),
            rev: row.get(1)?,
            seq: row.get(2)?,
            blob: Blob(row.get(3)?),
        };
        page_bytes += change.blob.0.len();
        let is_full = items.len() >= LARGEST_PAGE_ITEMS || page_bytes > LARGEST_PAGE_BYTES;
        if let Some(last) = items.last().filter(|_| is_full) {
            next_cursor = Some(last.seq);
            break;
        }
        items.push(change);
    }
    Ok(ChangesPage {
        items,
        next_cursor,
        latest_seq,
        header_rev: epoch,
    })
}

pub(crate) fn push_shared_items(
    connection: &mut Connection,
    user_id: i64,
    vault_id: VaultId,
    pushes: &[ItemPush],
) -> Result<PushResponse, ApiError> {
    if pushes.len() > LARGEST_PAGE_ITEMS {
        return Err(ApiError::TooLarge);
    }
    let mut seen_ids = HashSet::with_capacity(pushes.len());
    for push in pushes {
        if !seen_ids.insert(push.id) {
            return Err(ApiError::Invalid {
                field: "items",
                detail: "Each item can only appear once per upload.",
            });
        }
    }
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let role = member_role(&transaction, vault_id, user_id)?;
    if !role.can_write() {
        return Err(ApiError::Forbidden);
    }
    let (mut latest_seq, mut item_count, mut stored_bytes): (u64, u64, u64) = transaction
        .query_row(
            "SELECT latest_seq, item_count, stored_bytes FROM shared_vaults WHERE id = ?1",
            params![vault_id.as_bytes()],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?
        .ok_or(ApiError::NotFound)?;
    let mut response = PushResponse {
        accepted: Vec::new(),
        outdated: Vec::new(),
    };
    for push in pushes {
        if push.rev == 0 {
            return Err(ApiError::Invalid {
                field: "rev",
                detail: "Item revisions start at 1.",
            });
        }
        if push.blob.0.is_empty() || push.blob.0.len() > LARGEST_ITEM_BYTES {
            return Err(ApiError::TooLarge);
        }
        let stored: Option<(u64, Vec<u8>)> = transaction
            .prepare_cached("SELECT rev, blob FROM shared_items WHERE vault_id = ?1 AND id = ?2")?
            .query_row(params![vault_id.as_bytes(), push.id.as_bytes()], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .optional()?;
        let (stored_rev, stored_blob) = stored.unwrap_or_default();
        if stored_rev == push.rev && stored_blob == push.blob.0 {
            response.accepted.push(push.id);
            continue;
        }
        if push.rev != stored_rev + 1 {
            response.outdated.push(push.id);
            continue;
        }
        latest_seq = latest_seq.checked_add(1).ok_or(ApiError::VaultFull)?;
        item_count = item_count.saturating_add(u64::from(stored_rev == 0));
        stored_bytes = stored_bytes
            .saturating_sub(u64::try_from(stored_blob.len()).unwrap_or(u64::MAX))
            .saturating_add(u64::try_from(push.blob.0.len()).unwrap_or(u64::MAX));
        transaction
            .prepare_cached(
                "INSERT INTO shared_items (vault_id, id, rev, seq, blob) VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT (vault_id, id) DO UPDATE
                 SET rev = excluded.rev, seq = excluded.seq, blob = excluded.blob",
            )?
            .execute(params![
                vault_id.as_bytes(),
                push.id.as_bytes(),
                push.rev,
                latest_seq,
                push.blob.0.as_slice()
            ])?;
        response.accepted.push(push.id);
    }
    if item_count > MOST_SHARED_ITEMS || stored_bytes > MOST_SHARED_BYTES {
        return Err(ApiError::VaultFull);
    }
    transaction.execute(
        "UPDATE shared_vaults SET latest_seq = ?2, item_count = ?3, stored_bytes = ?4 WHERE id = ?1",
        params![vault_id.as_bytes(), latest_seq, item_count, stored_bytes],
    )?;
    transaction.commit()?;
    Ok(response)
}

pub(crate) fn add_shared_member(
    connection: &mut Connection,
    user_id: i64,
    vault_id: VaultId,
    request: &AddSharedMemberRequest,
    now_ms: u64,
) -> Result<(), ApiError> {
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if member_role(&transaction, vault_id, user_id)? != SharedRole::Owner {
        return Err(ApiError::Forbidden);
    }
    let caller_name = username_of(&transaction, user_id)?;
    let epoch: u64 = transaction.query_row(
        "SELECT epoch FROM shared_vaults WHERE id = ?1",
        params![vault_id.as_bytes()],
        |row| row.get(0),
    )?;
    validate_envelope(&request.member, epoch)?;
    if request.member.sender_username != caller_name {
        return Err(ApiError::Invalid {
            field: "senderUsername",
            detail: "Envelopes must be signed by the inviting owner.",
        });
    }
    let count: usize = transaction.query_row(
        "SELECT count(*) FROM shared_members WHERE vault_id = ?1",
        params![vault_id.as_bytes()],
        |row| row.get(0),
    )?;
    if count >= MOST_MEMBERS_PER_VAULT {
        return Err(ApiError::VaultFull);
    }
    let member_id = user_id_with_keys(&transaction, &request.member.username)?;
    let already_member = transaction
        .query_row(
            "SELECT 1 FROM shared_members WHERE vault_id = ?1 AND user_id = ?2",
            params![vault_id.as_bytes(), member_id],
            |_| Ok(()),
        )
        .optional()?
        .is_some();
    if already_member {
        return Err(ApiError::Outdated);
    }
    insert_member(&transaction, vault_id, member_id, &request.member, now_ms)?;
    transaction.commit()?;
    Ok(())
}

fn validate_shared_rotation_items(items: &[ItemPush]) -> Result<(u64, u64), ApiError> {
    let count = u64::try_from(items.len()).unwrap_or(u64::MAX);
    if count > MOST_SHARED_ITEMS {
        return Err(ApiError::VaultFull);
    }
    let mut seen = HashSet::with_capacity(items.len());
    let mut bytes = 0_u64;
    for push in items {
        if !seen.insert(push.id) || push.rev != 1 {
            return Err(ApiError::Invalid {
                field: "items",
                detail: "Rotated items must be unique and start at revision 1.",
            });
        }
        if push.blob.0.is_empty() || push.blob.0.len() > LARGEST_ITEM_BYTES {
            return Err(ApiError::TooLarge);
        }
        bytes = bytes.saturating_add(u64::try_from(push.blob.0.len()).unwrap_or(u64::MAX));
    }
    if bytes > MOST_SHARED_BYTES {
        return Err(ApiError::VaultFull);
    }
    Ok((count, bytes))
}

pub(crate) fn rotate_shared_vault(
    connection: &mut Connection,
    user_id: i64,
    vault_id: VaultId,
    request: &RotateSharedVaultRequest,
    now_ms: u64,
) -> Result<RotateSharedVaultResponse, ApiError> {
    if request.name_blob.0.is_empty() || request.name_blob.0.len() > LARGEST_NAME_BLOB {
        return Err(ApiError::Invalid {
            field: "nameBlob",
            detail: "The shared vault name is missing or too long.",
        });
    }
    if request.members.is_empty() || request.members.len() > MOST_MEMBERS_PER_VAULT {
        return Err(ApiError::Invalid {
            field: "members",
            detail: "A shared vault needs 1 to 100 members.",
        });
    }
    let (item_count, stored_bytes) = validate_shared_rotation_items(&request.items)?;
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if member_role(&transaction, vault_id, user_id)? != SharedRole::Owner {
        return Err(ApiError::Forbidden);
    }
    let caller_name = username_of(&transaction, user_id)?;
    let current_epoch: u64 = transaction.query_row(
        "SELECT epoch FROM shared_vaults WHERE id = ?1",
        params![vault_id.as_bytes()],
        |row| row.get(0),
    )?;
    if current_epoch != request.expected_epoch || request.epoch != current_epoch + 1 {
        return Err(ApiError::Outdated);
    }
    let mut seen = HashSet::with_capacity(request.members.len());
    let mut has_owner = false;
    let mut resolved = Vec::with_capacity(request.members.len());
    for envelope in &request.members {
        validate_envelope(envelope, request.epoch)?;
        if envelope.sender_username != caller_name {
            return Err(ApiError::Invalid {
                field: "senderUsername",
                detail: "Rotated envelopes must be signed by the rotating owner.",
            });
        }
        let member_id = user_id_with_keys(&transaction, &envelope.username)?;
        if !seen.insert(member_id) {
            return Err(ApiError::Invalid {
                field: "members",
                detail: "Each member can only be listed once.",
            });
        }
        if envelope.role == SharedRole::Owner {
            has_owner = true;
        }
        resolved.push((member_id, envelope));
    }
    if !has_owner {
        return Err(ApiError::Invalid {
            field: "members",
            detail: "A shared vault must keep at least one owner.",
        });
    }
    transaction.execute(
        "DELETE FROM shared_members WHERE vault_id = ?1",
        params![vault_id.as_bytes()],
    )?;
    for (member_id, envelope) in resolved {
        insert_member(&transaction, vault_id, member_id, envelope, now_ms)?;
    }
    transaction.execute(
        "DELETE FROM shared_items WHERE vault_id = ?1",
        params![vault_id.as_bytes()],
    )?;
    let mut seq = 0_u64;
    for push in &request.items {
        seq = seq.checked_add(1).ok_or(ApiError::VaultFull)?;
        transaction
            .prepare_cached(
                "INSERT INTO shared_items (vault_id, id, rev, seq, blob) VALUES (?1, ?2, ?3, ?4, ?5)",
            )?
            .execute(params![
                vault_id.as_bytes(),
                push.id.as_bytes(),
                push.rev,
                seq,
                push.blob.0.as_slice()
            ])?;
    }
    transaction.execute(
        "UPDATE shared_vaults
         SET epoch = ?2, name_blob = ?3, latest_seq = ?4, item_count = ?5, stored_bytes = ?6
         WHERE id = ?1",
        params![
            vault_id.as_bytes(),
            request.epoch,
            request.name_blob.0.as_slice(),
            seq,
            item_count,
            stored_bytes
        ],
    )?;
    transaction.commit()?;
    Ok(RotateSharedVaultResponse {
        latest_seq: seq,
        epoch: request.epoch,
    })
}

pub(crate) fn leave_or_delete_shared_vault(
    connection: &mut Connection,
    user_id: i64,
    vault_id: VaultId,
) -> Result<(), ApiError> {
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let role = member_role(&transaction, vault_id, user_id)?;
    let other_owners: usize = transaction.query_row(
        "SELECT count(*) FROM shared_members WHERE vault_id = ?1 AND role = 'owner' AND user_id != ?2",
        params![vault_id.as_bytes(), user_id],
        |row| row.get(0),
    )?;
    if role == SharedRole::Owner && other_owners == 0 {
        transaction.execute(
            "DELETE FROM shared_vaults WHERE id = ?1",
            params![vault_id.as_bytes()],
        )?;
    } else {
        transaction.execute(
            "DELETE FROM shared_members WHERE vault_id = ?1 AND user_id = ?2",
            params![vault_id.as_bytes(), user_id],
        )?;
    }
    transaction.commit()?;
    Ok(())
}
