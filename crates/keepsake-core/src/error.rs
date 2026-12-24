use keepsake_protocol::{AttachmentId, ItemId};

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum CoreError {
    #[error("That master password is wrong.")]
    WrongCredentials,
    #[error("That isn't a valid Secret Key. Check it for typos.")]
    BadSecretKey,
    #[error("Passwords need at least {shortest} characters.")]
    ShortPassword { shortest: usize },
    #[error("Passwords can be at most {longest} characters.")]
    LongPassword { longest: usize },
    #[error("Use a different password for the server and the vault.")]
    ReusedPassword,
    #[error("Usernames are 1 to 64 letters, digits, dots, dashes, underscores or @ signs.")]
    BadUsername,
    #[error("The server asked for unsafe key settings, so nothing was unlocked.")]
    UnsafeKeySettings,
    #[error("The vault header couldn't be verified. Sync has stopped.")]
    TamperedHeader,
    #[error("The saved vault metadata on this device was modified. Sync has stopped.")]
    TamperedState,
    #[error("Item {item} was changed by someone without your keys. Sync has stopped.")]
    Tampered { item: ItemId },
    #[error("Attachment {id} couldn't be verified.")]
    TamperedAttachment { id: AttachmentId },
    #[error("The server sent older data than this device already has. Sync has stopped.")]
    RolledBack,
    #[error("This vault was written by a newer version. Update Keepsake to open it.")]
    NewerFormat,
    #[error("That entry is too large. Shorten its notes or custom fields.")]
    TooLarge,
    #[error("The username, server password or Secret Key is wrong.")]
    SignInRefused,
    #[error("The server's answer couldn't be read.")]
    BadServerMessage,
    #[error("That entry no longer exists.")]
    MissingItem,
    #[error("That one-time code setup isn't valid.")]
    BadOneTimeCode,
    #[error("Pick at least one kind of character, and enough length to fit them.")]
    BadGeneratorOptions,
    #[error("That KeePass file couldn't be opened: {reason}")]
    KeePassFile { reason: String },
    #[error("Passkey error: {reason}")]
    Passkey { reason: String },
}
