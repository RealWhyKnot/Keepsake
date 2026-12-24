use serde::{Deserialize, Serialize};

use crate::bytes::Blob;
use crate::id::{AttachmentId, ItemId, LoginId, SessionId, VaultId};

pub const LARGEST_ITEM_BYTES: usize = 1_048_576;
pub const LARGEST_PAGE_ITEMS: usize = 200;
pub const LARGEST_PAGE_BYTES: usize = 4_194_304;
pub const LARGEST_REQUEST_BYTES: usize = 8_388_608;
pub const ATTACHMENT_CHUNK_PLAIN_BYTES: usize = 65_536;
pub const ATTACHMENT_CHUNK_OVERHEAD_BYTES: usize = 40;
pub const ATTACHMENT_CHUNK_CIPHER_BYTES: usize =
    ATTACHMENT_CHUNK_PLAIN_BYTES + ATTACHMENT_CHUNK_OVERHEAD_BYTES;
pub const LARGEST_ATTACHMENT_BYTES: u64 = 52_428_800;
pub const MOST_ATTACHMENT_BYTES_PER_VAULT: u64 = 1_073_741_824;
pub const LARGEST_UPLOAD_CHUNKS: usize = 32;
pub const LONGEST_DEVICE_NAME: usize = 64;
pub const VAULT_HEADER_SALT_BYTES: usize = 32;
pub const VAULT_HEADER_WRAPPED_KEY_BYTES: usize = 72;
pub const VAULT_HEADER_AUTH_BYTES: usize = 32;
pub const LEAST_KDF_MEMORY_KIB: u32 = 65_536;
pub const MOST_KDF_MEMORY_KIB: u32 = 524_288;
pub const LEAST_KDF_PASSES: u32 = 3;
pub const MOST_KDF_PASSES: u32 = 10;
pub const MOST_KDF_LANES: u32 = 4;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegisterStartRequest {
    pub invite: String,
    pub username: String,
    pub message: Blob,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegisterStartResponse {
    pub message: Blob,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegisterFinishRequest {
    pub invite: String,
    pub username: String,
    pub message: Blob,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginStartRequest {
    pub username: String,
    pub device_name: String,
    pub device_public_key: Blob,
    pub message: Blob,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginStartResponse {
    pub login_id: LoginId,
    pub message: Blob,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginFinishRequest {
    pub login_id: LoginId,
    pub message: Blob,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginFinishResponse {
    pub session_id: SessionId,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KdfSettings {
    pub memory_kib: u32,
    pub passes: u32,
    pub lanes: u32,
    pub salt: Blob,
}

impl KdfSettings {
    #[must_use]
    pub fn is_safe(&self) -> bool {
        (LEAST_KDF_MEMORY_KIB..=MOST_KDF_MEMORY_KIB).contains(&self.memory_kib)
            && (LEAST_KDF_PASSES..=MOST_KDF_PASSES).contains(&self.passes)
            && (1..=MOST_KDF_LANES).contains(&self.lanes)
            && self.salt.0.len() == VAULT_HEADER_SALT_BYTES
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultHeader {
    pub vault_id: VaultId,
    pub rev: u64,
    pub kdf: KdfSettings,
    pub wrapped_key: Blob,
    pub header_auth: Blob,
}

impl VaultHeader {
    #[must_use]
    pub fn is_well_formed(&self) -> bool {
        self.rev >= 1
            && self.kdf.is_safe()
            && self.wrapped_key.0.len() == VAULT_HEADER_WRAPPED_KEY_BYTES
            && self.header_auth.0.len() == VAULT_HEADER_AUTH_BYTES
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemPush {
    pub id: ItemId,
    pub rev: u64,
    pub blob: Blob,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PushRequest {
    pub items: Vec<ItemPush>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PushResponse {
    pub accepted: Vec<ItemId>,
    pub outdated: Vec<ItemId>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemChange {
    pub id: ItemId,
    pub rev: u64,
    pub seq: u64,
    pub blob: Blob,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangesPage {
    pub items: Vec<ItemChange>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_cursor: Option<u64>,
    pub latest_seq: u64,
    pub header_rev: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    pub id: SessionId,
    pub name: String,
    pub created_at_ms: u64,
    pub last_seen_at_ms: u64,
    pub is_current: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DevicesPage {
    pub items: Vec<Device>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PasswordChangeStartRequest {
    pub current_message: Blob,
    pub next_message: Blob,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PasswordChangeStartResponse {
    pub change_id: LoginId,
    pub current_message: Blob,
    pub next_message: Blob,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PasswordChangeFinishRequest {
    pub change_id: LoginId,
    pub current_message: Blob,
    pub next_message: Blob,
    #[serde(default)]
    pub revoke_other_devices: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RotateVaultRequest {
    pub expected_header_rev: u64,
    pub header: VaultHeader,
    pub items: Vec<ItemPush>,
    #[serde(default)]
    pub revoke_other_devices: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub password_change: Option<PasswordChangeFinishRequest>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RotateVaultResponse {
    pub latest_seq: u64,
    pub header_rev: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentChunk {
    pub index: u32,
    pub data: Blob,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadAttachmentChunksRequest {
    pub chunks: Vec<AttachmentChunk>,
    pub complete: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentChunksResponse {
    pub id: AttachmentId,
    pub total_chunks: u32,
    pub byte_len: u64,
    pub chunks: Vec<AttachmentChunk>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SharedRole {
    Owner,
    Editor,
    Viewer,
}

impl SharedRole {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Owner => "owner",
            Self::Editor => "editor",
            Self::Viewer => "viewer",
        }
    }

    #[must_use]
    pub fn from_db(text: &str) -> Option<Self> {
        match text {
            "owner" => Some(Self::Owner),
            "editor" => Some(Self::Editor),
            "viewer" => Some(Self::Viewer),
            _ => None,
        }
    }

    #[must_use]
    pub const fn can_write(self) -> bool {
        matches!(self, Self::Owner | Self::Editor)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountKeysRequest {
    pub exchange_public: Blob,
    pub signing_public: Blob,
    pub sealed_private: Blob,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountKeysResponse {
    pub username: String,
    pub exchange_public: Blob,
    pub signing_public: Blob,
    pub sealed_private: Blob,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserPublicKeysResponse {
    pub username: String,
    pub exchange_public: Blob,
    pub signing_public: Blob,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedMemberEnvelope {
    pub username: String,
    pub role: SharedRole,
    pub epoch: u64,
    pub sender_username: String,
    pub sender_signing_public: Blob,
    pub ephemeral_public: Blob,
    pub wrapped_key: Blob,
    pub signature: Blob,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateSharedVaultRequest {
    pub vault_id: VaultId,
    pub name_blob: Blob,
    pub members: Vec<SharedMemberEnvelope>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddSharedMemberRequest {
    pub member: SharedMemberEnvelope,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RotateSharedVaultRequest {
    pub expected_epoch: u64,
    pub epoch: u64,
    pub name_blob: Blob,
    pub members: Vec<SharedMemberEnvelope>,
    pub items: Vec<ItemPush>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RotateSharedVaultResponse {
    pub latest_seq: u64,
    pub epoch: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedMemberSummary {
    pub username: String,
    pub role: SharedRole,
    pub exchange_public: Blob,
    pub signing_public: Blob,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedVaultSummary {
    pub vault_id: VaultId,
    pub epoch: u64,
    pub role: SharedRole,
    pub name_blob: Blob,
    pub latest_seq: u64,
    pub envelope: SharedMemberEnvelope,
    pub members: Vec<SharedMemberSummary>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedVaultsResponse {
    pub vaults: Vec<SharedVaultSummary>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebDavStatusResponse {
    pub enabled: bool,
    pub username: String,
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub etag: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub byte_len: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at_ms: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebDavEnableResponse {
    pub username: String,
    pub password: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PutKeePassFileRequest {
    pub data: Blob,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_etag: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeePassFileInfoResponse {
    pub etag: String,
    pub byte_len: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeePassFileResponse {
    pub etag: String,
    pub byte_len: u64,
    pub updated_at_ms: u64,
    pub data: Blob,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Problem {
    #[serde(rename = "type")]
    pub kind: String,
    pub title: String,
    pub status: u16,
    pub detail: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub field: Option<String>,
    pub request_id: String,
}
