use keepsake_protocol::{OsRandom, Suite};
use opaque_ke::ServerSetup;
use rusqlite::{Connection, OptionalExtension, params};
use zeroize::Zeroizing;

use crate::db::DbError;

pub(crate) struct SignInSetup(pub(super) ServerSetup<Suite>);

impl SignInSetup {
    pub(crate) fn load(connection: &mut Connection) -> Result<Self, DbError> {
        let fresh = Zeroizing::new(ServerSetup::<Suite>::new(&mut OsRandom).serialize());
        connection.execute(
            "INSERT INTO sign_in_setup (id, keys) VALUES (1, ?1) ON CONFLICT DO NOTHING",
            params![fresh.as_slice()],
        )?;
        let keys: Option<Zeroizing<Vec<u8>>> = connection
            .query_row("SELECT keys FROM sign_in_setup WHERE id = 1", [], |row| {
                row.get::<_, Vec<u8>>(0).map(Zeroizing::new)
            })
            .optional()?;
        keys.and_then(|keys| ServerSetup::deserialize(&keys).ok())
            .map(Self)
            .ok_or(DbError::Corrupt("the sign-in keys"))
    }
}
