use std::collections::HashSet;

use keepsake_protocol::VaultId;
use keepsake_protocol::wire::{
    AddSharedMemberRequest, ItemPush, LARGEST_ITEM_BYTES, RotateSharedVaultRequest,
    RotateSharedVaultResponse, SharedRole,
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};

use super::{
    LARGEST_NAME_BLOB, MOST_MEMBERS_PER_VAULT, MOST_SHARED_BYTES, MOST_SHARED_ITEMS, insert_member,
    member_role, user_id_with_keys, username_of, validate_envelope,
};
use crate::error::ApiError;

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
