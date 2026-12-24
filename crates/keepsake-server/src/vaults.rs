use std::collections::HashSet;

use keepsake_protocol::wire::{
    ChangesPage, ItemChange, ItemPush, LARGEST_ITEM_BYTES, LARGEST_PAGE_BYTES, LARGEST_PAGE_ITEMS,
    PushResponse, VaultHeader,
};
use keepsake_protocol::{Blob, ItemId};
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};

use crate::db::DbError;
use crate::error::ApiError;

const MOST_ITEMS: u64 = 50_000;
const MOST_STORED_BYTES: u64 = 536_870_912;

pub(crate) fn read_header(connection: &Connection, user_id: i64) -> Result<VaultHeader, ApiError> {
    let header: String = connection
        .query_row(
            "SELECT header FROM vaults WHERE user_id = ?1",
            params![user_id],
            |row| row.get(0),
        )
        .optional()?
        .ok_or(ApiError::NotFound)?;
    let header = serde_json::from_str(&header).or(Err(DbError::Corrupt("a vault header")))?;
    Ok(header)
}

pub(crate) fn write_header(
    connection: &mut Connection,
    user_id: i64,
    header: &VaultHeader,
) -> Result<(), ApiError> {
    if !header.is_well_formed() {
        return Err(ApiError::Invalid {
            field: "header",
            detail: "The vault header has unsafe or malformed key settings.",
        });
    }
    let text = serde_json::to_string(header).or(Err(DbError::Corrupt("a vault header")))?;
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let previous = match read_header(&transaction, user_id) {
        Ok(previous) => Some(previous),
        Err(ApiError::NotFound) => None,
        Err(error) => return Err(error),
    };
    if previous.as_ref() == Some(header) {
        return Ok(());
    }
    let is_next = previous.as_ref().map_or(header.rev == 1, |previous| {
        previous.vault_id == header.vault_id && header.rev == previous.rev + 1
    });
    if !is_next {
        return Err(ApiError::Outdated);
    }
    transaction.execute(
        "INSERT INTO vaults (user_id, header, header_rev, latest_seq, item_count, stored_bytes)
         VALUES (?1, ?2, ?3, 0, 0, 0)
         ON CONFLICT (user_id) DO UPDATE SET header = excluded.header, header_rev = excluded.header_rev",
        params![user_id, text, header.rev],
    )?;
    transaction.commit()?;
    Ok(())
}

pub(crate) fn read_changes(
    connection: &mut Connection,
    user_id: i64,
    cursor: u64,
) -> Result<ChangesPage, ApiError> {
    let transaction = connection.transaction()?;
    let (latest_seq, header_rev) = transaction
        .query_row(
            "SELECT latest_seq, header_rev FROM vaults WHERE user_id = ?1",
            params![user_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?
        .ok_or(ApiError::NotFound)?;
    let mut query = transaction.prepare_cached(
        "SELECT id, rev, seq, blob FROM items WHERE user_id = ?1 AND seq > ?2 ORDER BY seq",
    )?;
    let mut rows = query.query(params![user_id, i64::try_from(cursor).unwrap_or(i64::MAX)])?;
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
        header_rev,
    })
}

struct Totals {
    latest_seq: u64,
    item_count: u64,
    stored_bytes: u64,
}

pub(crate) fn push_items(
    connection: &mut Connection,
    user_id: i64,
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
    let mut totals = transaction
        .query_row(
            "SELECT latest_seq, item_count, stored_bytes FROM vaults WHERE user_id = ?1",
            params![user_id],
            |row| {
                Ok(Totals {
                    latest_seq: row.get(0)?,
                    item_count: row.get(1)?,
                    stored_bytes: row.get(2)?,
                })
            },
        )
        .optional()?
        .ok_or(ApiError::NotFound)?;
    let mut response = PushResponse {
        accepted: Vec::new(),
        outdated: Vec::new(),
    };
    for push in pushes {
        if store_push(&transaction, user_id, push, &mut totals)? {
            response.accepted.push(push.id);
        } else {
            response.outdated.push(push.id);
        }
    }
    if totals.item_count > MOST_ITEMS || totals.stored_bytes > MOST_STORED_BYTES {
        return Err(ApiError::VaultFull);
    }
    transaction.execute(
        "UPDATE vaults SET latest_seq = ?2, item_count = ?3, stored_bytes = ?4 WHERE user_id = ?1",
        params![
            user_id,
            totals.latest_seq,
            totals.item_count,
            totals.stored_bytes
        ],
    )?;
    transaction.commit()?;
    Ok(response)
}

fn store_push(
    transaction: &Transaction<'_>,
    user_id: i64,
    push: &ItemPush,
    totals: &mut Totals,
) -> Result<bool, ApiError> {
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
        .prepare_cached("SELECT rev, blob FROM items WHERE user_id = ?1 AND id = ?2")?
        .query_row(params![user_id, push.id.as_bytes()], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })
        .optional()?;
    let (stored_rev, stored_blob) = stored.unwrap_or_default();
    if stored_rev == push.rev && stored_blob == push.blob.0 {
        return Ok(true);
    }
    if push.rev != stored_rev + 1 {
        return Ok(false);
    }
    totals.latest_seq = totals
        .latest_seq
        .checked_add(1)
        .ok_or(ApiError::VaultFull)?;
    totals.item_count = totals.item_count.saturating_add(u64::from(stored_rev == 0));
    totals.stored_bytes = totals
        .stored_bytes
        .saturating_sub(byte_count(&stored_blob))
        .saturating_add(byte_count(&push.blob.0));
    transaction
        .prepare_cached(
            "INSERT INTO items (user_id, id, rev, seq, blob) VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT (user_id, id) DO UPDATE
             SET rev = excluded.rev, seq = excluded.seq, blob = excluded.blob",
        )?
        .execute(params![
            user_id,
            push.id.as_bytes(),
            push.rev,
            totals.latest_seq,
            push.blob.0
        ])?;
    Ok(true)
}

fn byte_count(bytes: &[u8]) -> u64 {
    u64::try_from(bytes.len()).expect("a slice length always fits in 64 bits")
}
