use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use keepsake_protocol::AttachmentId;
use keepsake_protocol::Blob;
use keepsake_protocol::wire::{
    ATTACHMENT_CHUNK_CIPHER_BYTES, ATTACHMENT_CHUNK_OVERHEAD_BYTES, AttachmentChunk,
    AttachmentChunksResponse, LARGEST_ATTACHMENT_BYTES, LARGEST_UPLOAD_CHUNKS,
    MOST_ATTACHMENT_BYTES_PER_VAULT, UploadAttachmentChunksRequest,
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use tokio::sync::Mutex;

use crate::App;
use crate::db::{prepare_folder, restrict_file};
use crate::error::ApiError;

#[derive(Default)]
pub(crate) struct AttachmentLock(Mutex<()>);

fn user_folder(data_dir: &Path, user_id: i64) -> PathBuf {
    data_dir.join("attachments").join(format!("u{user_id}"))
}

fn final_path(data_dir: &Path, user_id: i64, id: AttachmentId) -> PathBuf {
    user_folder(data_dir, user_id).join(format!("{id}.bin"))
}

fn part_path(data_dir: &Path, user_id: i64, id: AttachmentId) -> PathBuf {
    user_folder(data_dir, user_id).join(format!("{id}.part"))
}

fn chunk_stride() -> u64 {
    u64::try_from(ATTACHMENT_CHUNK_CIPHER_BYTES).expect("chunk cipher size fits in u64")
}

fn max_cipher_bytes() -> u64 {
    let chunk_plain =
        u64::try_from(ATTACHMENT_CHUNK_CIPHER_BYTES - ATTACHMENT_CHUNK_OVERHEAD_BYTES)
            .expect("chunk plain size fits in u64");
    let max_chunks = LARGEST_ATTACHMENT_BYTES.div_ceil(chunk_plain);
    let overhead = u64::try_from(ATTACHMENT_CHUNK_OVERHEAD_BYTES).expect("overhead fits in u64");
    LARGEST_ATTACHMENT_BYTES.saturating_add(max_chunks.saturating_mul(overhead))
}

fn validate_chunk_batch(
    request: &UploadAttachmentChunksRequest,
    existing_chunks: u32,
) -> Result<(u32, u64), ApiError> {
    if request.chunks.is_empty() || request.chunks.len() > LARGEST_UPLOAD_CHUNKS {
        return Err(ApiError::Invalid {
            field: "chunks",
            detail: "Upload 1 to 32 encrypted chunks at a time.",
        });
    }
    let expected_start = if request.chunks[0].index == 0 {
        0
    } else {
        existing_chunks
    };
    let mut batch_bytes = 0_u64;
    for (offset, chunk) in request.chunks.iter().enumerate() {
        let offset_u32 = u32::try_from(offset).or(Err(ApiError::TooLarge))?;
        let expected_index = expected_start
            .checked_add(offset_u32)
            .ok_or(ApiError::TooLarge)?;
        if chunk.index != expected_index {
            return Err(ApiError::Invalid {
                field: "chunks",
                detail: "Attachment chunks must be uploaded in order without gaps.",
            });
        }
        let is_last = request.complete && offset + 1 == request.chunks.len();
        let len = chunk.data.0.len();
        let valid_len = if is_last {
            (ATTACHMENT_CHUNK_OVERHEAD_BYTES..=ATTACHMENT_CHUNK_CIPHER_BYTES).contains(&len)
        } else {
            len == ATTACHMENT_CHUNK_CIPHER_BYTES
        };
        if !valid_len {
            return Err(ApiError::Invalid {
                field: "chunks",
                detail: "An encrypted attachment chunk has an invalid size.",
            });
        }
        batch_bytes = batch_bytes.saturating_add(u64::try_from(len).unwrap_or(u64::MAX));
    }
    let count = u32::try_from(request.chunks.len()).or(Err(ApiError::TooLarge))?;
    let next_chunks = expected_start
        .checked_add(count)
        .ok_or(ApiError::TooLarge)?;
    let existing_bytes = u64::from(expected_start).saturating_mul(chunk_stride());
    let total_bytes = existing_bytes.saturating_add(batch_bytes);
    if total_bytes > max_cipher_bytes() {
        return Err(ApiError::TooLarge);
    }
    Ok((next_chunks, total_bytes))
}

fn check_vault_and_quota(
    connection: &Connection,
    user_id: i64,
    id: AttachmentId,
    additional_bytes: u64,
) -> Result<(), ApiError> {
    let has_vault = connection
        .query_row(
            "SELECT 1 FROM vaults WHERE user_id = ?1",
            params![user_id],
            |_| Ok(()),
        )
        .optional()?
        .is_some();
    if !has_vault {
        return Err(ApiError::NotFound);
    }
    let already_exists = connection
        .query_row(
            "SELECT 1 FROM attachments WHERE user_id = ?1 AND id = ?2",
            params![user_id, id.as_bytes()],
            |_| Ok(()),
        )
        .optional()?
        .is_some();
    if already_exists {
        return Err(ApiError::Outdated);
    }
    let used: u64 = connection.query_row(
        "SELECT COALESCE(SUM(byte_len), 0) FROM attachments WHERE user_id = ?1",
        params![user_id],
        |row| row.get(0),
    )?;
    if used.saturating_add(additional_bytes) > MOST_ATTACHMENT_BYTES_PER_VAULT {
        return Err(ApiError::VaultFull);
    }
    Ok(())
}

pub(crate) async fn upload_chunks(
    app: &App,
    user_id: i64,
    id: AttachmentId,
    request: UploadAttachmentChunksRequest,
) -> Result<(), ApiError> {
    let folder = user_folder(&app.config.data_dir, user_id);
    let final_file = final_path(&app.config.data_dir, user_id, id);
    let part_file = part_path(&app.config.data_dir, user_id, id);
    let request_copy = request;
    let complete = request_copy.complete;
    let total_info = {
        let _guard = app.attachment_lock.0.lock().await;
        let final_check = final_file.clone();
        let part_check = part_file.clone();
        let existing_chunks = tokio::task::spawn_blocking(move || -> Result<u32, ApiError> {
            if final_check.exists() {
                return Err(ApiError::Outdated);
            }
            if part_check.exists() {
                let len = std::fs::metadata(&part_check)?.len();
                if !len.is_multiple_of(chunk_stride()) {
                    return Err(ApiError::Invalid {
                        field: "chunks",
                        detail: "Restart the attachment upload from chunk 0.",
                    });
                }
                u32::try_from(len / chunk_stride()).or(Err(ApiError::TooLarge))
            } else {
                Ok(0)
            }
        })
        .await
        .map_err(|error| ApiError::Db(crate::db::DbError::Task(error)))??;
        let (total_chunks, total_bytes) = validate_chunk_batch(&request_copy, existing_chunks)?;
        let is_restart = request_copy.chunks[0].index == 0;
        let check_bytes = total_bytes;
        app.db
            .call(move |connection| check_vault_and_quota(connection, user_id, id, check_bytes))
            .await?;
        let folder_move = folder.clone();
        let part_move = part_file.clone();
        let final_move = final_file.clone();
        tokio::task::spawn_blocking(move || -> Result<(), ApiError> {
            prepare_folder(&folder_move)?;
            let mut file = OpenOptions::new()
                .create(true)
                .write(true)
                .truncate(is_restart)
                .append(!is_restart)
                .open(&part_move)?;
            for chunk in &request_copy.chunks {
                file.write_all(&chunk.data.0)?;
            }
            file.sync_all()?;
            restrict_file(&part_move)?;
            if complete {
                std::fs::rename(&part_move, &final_move)?;
            }
            Ok(())
        })
        .await
        .map_err(|error| ApiError::Db(crate::db::DbError::Task(error)))??;
        (total_chunks, total_bytes)
    };
    if complete {
        let (total_chunks, total_bytes) = total_info;
        let now_ms = app.clock.now_ms();
        let inserted = app
            .db
            .call(move |connection| {
                let transaction =
                    connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
                check_vault_and_quota(&transaction, user_id, id, total_bytes)?;
                transaction.execute(
                    "INSERT INTO attachments (user_id, id, chunk_count, byte_len, created_at_ms)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![user_id, id.as_bytes(), total_chunks, total_bytes, now_ms],
                )?;
                transaction.commit()?;
                Ok::<(), ApiError>(())
            })
            .await;
        if let Err(error) = inserted {
            let _ = std::fs::remove_file(&final_file);
            return Err(error);
        }
    }
    Ok(())
}

pub(crate) async fn read_chunks(
    app: &App,
    user_id: i64,
    id: AttachmentId,
    start: u32,
    count: usize,
) -> Result<AttachmentChunksResponse, ApiError> {
    let (total_chunks, byte_len): (u32, u64) = app
        .db
        .call(move |connection| {
            connection
                .query_row(
                    "SELECT chunk_count, byte_len FROM attachments WHERE user_id = ?1 AND id = ?2",
                    params![user_id, id.as_bytes()],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()
                .map_err(ApiError::from)
        })
        .await?
        .ok_or(ApiError::NotFound)?;
    let requested = count.clamp(1, LARGEST_UPLOAD_CHUNKS);
    let path = final_path(&app.config.data_dir, user_id, id);
    let chunks = tokio::task::spawn_blocking(move || -> Result<Vec<AttachmentChunk>, ApiError> {
        if start >= total_chunks {
            return Ok(Vec::new());
        }
        let mut file = File::open(&path).map_err(|error| {
            if error.kind() == std::io::ErrorKind::NotFound {
                ApiError::NotFound
            } else {
                ApiError::Storage(error)
            }
        })?;
        let stride = chunk_stride();
        let offset = u64::from(start).saturating_mul(stride);
        file.seek(SeekFrom::Start(offset))?;
        let available = usize::try_from(total_chunks - start).unwrap_or(usize::MAX);
        let take = requested.min(available);
        let mut out = Vec::with_capacity(take);
        for step in 0..take {
            let index = start + u32::try_from(step).expect("step fits in u32");
            let chunk_start = u64::from(index).saturating_mul(stride);
            let remaining = byte_len.saturating_sub(chunk_start);
            let len = usize::try_from(remaining.min(stride)).expect("chunk len fits in usize");
            let mut buffer = vec![0_u8; len];
            file.read_exact(&mut buffer)?;
            out.push(AttachmentChunk {
                index,
                data: Blob(buffer),
            });
        }
        Ok(out)
    })
    .await
    .map_err(|error| ApiError::Db(crate::db::DbError::Task(error)))??;
    Ok(AttachmentChunksResponse {
        id,
        total_chunks,
        byte_len,
        chunks,
    })
}

pub(crate) async fn delete_attachment(
    app: &App,
    user_id: i64,
    id: AttachmentId,
) -> Result<(), ApiError> {
    let removed = app
        .db
        .call(move |connection| {
            connection
                .execute(
                    "DELETE FROM attachments WHERE user_id = ?1 AND id = ?2",
                    params![user_id, id.as_bytes()],
                )
                .map_err(ApiError::from)
        })
        .await?;
    let final_file = final_path(&app.config.data_dir, user_id, id);
    let part_file = part_path(&app.config.data_dir, user_id, id);
    let had_file = tokio::task::spawn_blocking(move || {
        let a = std::fs::remove_file(&final_file).is_ok();
        let b = std::fs::remove_file(&part_file).is_ok();
        a || b
    })
    .await
    .map_err(|error| ApiError::Db(crate::db::DbError::Task(error)))?;
    if removed == 0 && !had_file {
        return Err(ApiError::NotFound);
    }
    Ok(())
}
