use keepsake_core::{Content, EntryData, Vault, is_same_site, validate_rp_id};
use keepsake_protocol::wire::{
    LARGEST_PAGE_ITEMS, LARGEST_REQUEST_BYTES, PushRequest, VaultHeader,
};
use keepsake_protocol::{Blob, ItemId};
use serde::{Deserialize, Serialize};
use wasm_bindgen::JsError;
use wasm_bindgen::prelude::wasm_bindgen;

use crate::codec::{read, write};
use crate::keys::vault_key;

const PUSH_BUDGET_BYTES: usize = LARGEST_REQUEST_BYTES / 2;

#[wasm_bindgen]
pub struct OpenVault(Vault);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EntryInput {
    id: Option<ItemId>,
    data: EntryData,
    group: Option<ItemId>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PasskeyMatch {
    entry_id: ItemId,
    title: String,
    credential_id: Blob,
    rp_id: String,
    rp_name: String,
    user_name: String,
    user_display_name: String,
    created_at_ms: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GroupInput {
    id: Option<ItemId>,
    name: String,
    parent: Option<ItemId>,
}

#[wasm_bindgen]
impl OpenVault {
    pub fn load(header: &str, key: &[u8], cursor: u64, items: &str) -> Result<Self, JsError> {
        let header: VaultHeader = read(header)?;
        let vault = Vault::load(
            header.vault_id,
            header.rev,
            vault_key(key)?,
            cursor,
            read(items)?,
        )?;
        Ok(Self(vault))
    }

    #[wasm_bindgen(js_name = loadShared)]
    pub fn load_shared(
        vault_id: &str,
        epoch: u64,
        key: &[u8],
        cursor: u64,
        items: &str,
    ) -> Result<Self, JsError> {
        let vault = Vault::load(
            vault_id.parse()?,
            epoch,
            vault_key(key)?,
            cursor,
            read(items)?,
        )?;
        Ok(Self(vault))
    }

    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn cursor(&self) -> u64 {
        self.0.cursor()
    }

    #[wasm_bindgen(getter, js_name = headerRev)]
    #[must_use]
    pub fn header_rev(&self) -> u64 {
        self.0.header_rev()
    }

    #[wasm_bindgen(js_name = verifyHeader)]
    pub fn verify_header(&self, header: &str) -> Result<(), JsError> {
        self.0.verify_next_header(&read(header)?)?;
        Ok(())
    }

    #[wasm_bindgen(js_name = adoptHeader)]
    pub fn adopt_header(&mut self, header: &str) -> Result<(), JsError> {
        self.0.adopt_header(&read(header)?)?;
        Ok(())
    }

    #[wasm_bindgen(js_name = stateTag)]
    #[must_use]
    pub fn state_tag(&self, server: &str, username: &str) -> String {
        self.0.state_tag(server, username).to_text()
    }

    #[wasm_bindgen(js_name = verifyStateTag)]
    pub fn verify_state_tag(&self, server: &str, username: &str, tag: &str) -> Result<(), JsError> {
        let tag = keepsake_protocol::Blob::from_text(tag)
            .ok_or_else(|| JsError::new("The saved vault metadata couldn't be read."))?;
        self.0.verify_state_tag(server, username, &tag)?;
        Ok(())
    }

    pub fn entries(&self) -> Result<String, JsError> {
        write(&self.0.entries())
    }

    pub fn groups(&self) -> Result<String, JsError> {
        write(&self.0.groups())
    }

    pub fn entry(&self, id: &str) -> Result<String, JsError> {
        write(self.0.entry(id.parse()?)?)
    }

    #[wasm_bindgen(js_name = entriesFor)]
    pub fn entries_for(&self, page: &str) -> Result<String, JsError> {
        let mut entries = self.0.entries();
        entries.retain(|entry| entry.urls.iter().any(|saved| is_same_site(saved, page)));
        write(&entries)
    }

    #[wasm_bindgen(js_name = passkeysFor)]
    pub fn passkeys_for(&self, origin: &str, rp_id: &str) -> Result<String, JsError> {
        let rp = (!rp_id.is_empty()).then_some(rp_id);
        let (_, effective_rp) = validate_rp_id(origin, rp)?;
        let mut matches = Vec::new();
        for (id, content) in self.0.contents() {
            if let Content::Entry(entry) = content {
                for passkey in &entry.data.passkeys {
                    if passkey.rp_id == effective_rp {
                        matches.push(PasskeyMatch {
                            entry_id: id,
                            title: entry.data.title.clone(),
                            credential_id: passkey.credential_id.clone(),
                            rp_id: passkey.rp_id.clone(),
                            rp_name: passkey.rp_name.clone(),
                            user_name: passkey.user_name.clone(),
                            user_display_name: passkey.user_display_name.clone(),
                            created_at_ms: passkey.created_at_ms,
                        });
                    }
                }
            }
        }
        write(&matches)
    }

    #[wasm_bindgen(js_name = saveEntry)]
    pub fn save_entry(&mut self, input: &str, now_ms: u64) -> Result<String, JsError> {
        let input: EntryInput = read(input)?;
        let id = input.id.unwrap_or_else(ItemId::random);
        write(&self.0.save_entry(id, input.data, input.group, now_ms)?)
    }

    #[wasm_bindgen(js_name = saveGroup)]
    pub fn save_group(&mut self, input: &str, now_ms: u64) -> Result<String, JsError> {
        let input: GroupInput = read(input)?;
        let id = input.id.unwrap_or_else(ItemId::random);
        write(&self.0.save_group(id, input.name, input.parent, now_ms)?)
    }

    pub fn delete(&mut self, id: &str, now_ms: u64) -> Result<String, JsError> {
        write(&self.0.delete(id.parse()?, now_ms)?)
    }

    pub fn pushes(&self) -> Result<Option<String>, JsError> {
        let mut spent = 0;
        let items: Vec<_> = self
            .0
            .pushes()
            .into_iter()
            .take(LARGEST_PAGE_ITEMS)
            .take_while(|push| {
                let is_first = spent == 0;
                spent += push.blob.0.len();
                is_first || spent <= PUSH_BUDGET_BYTES
            })
            .collect();
        if items.is_empty() {
            return Ok(None);
        }
        write(&PushRequest { items }).map(Some)
    }

    pub fn accepted(&mut self, request: &str, accepted: &str) -> Result<String, JsError> {
        let request: PushRequest = read(request)?;
        let accepted: Vec<ItemId> = read(accepted)?;
        let changed = request
            .items
            .iter()
            .filter(|push| accepted.contains(&push.id))
            .map(|push| self.0.accepted(push))
            .collect::<Result<Vec<_>, _>>()?;
        write(&changed)
    }

    #[wasm_bindgen(js_name = applyPage)]
    pub fn apply_page(&mut self, page: &str) -> Result<String, JsError> {
        write(&self.0.apply_page(&read(page)?)?)
    }

    pub fn import(&mut self, items: &str) -> Result<String, JsError> {
        write(&self.0.import(read(items)?)?)
    }

    pub fn contents(&self) -> Result<String, JsError> {
        write(&self.0.contents().collect::<Vec<_>>())
    }
}
