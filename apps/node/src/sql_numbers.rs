//! Checked unsigned integer conversions at the SQLite boundary.

use std::error::Error;

use rusqlite::{
    Row, ToSql,
    types::{ToSqlOutput, Type},
};

pub(crate) struct SqlUnsigned<T>(pub T);

impl<T> ToSql for SqlUnsigned<T>
where
    T: Copy + TryInto<i64>,
    T::Error: Error + Send + Sync + 'static,
{
    fn to_sql(&self) -> rusqlite::Result<ToSqlOutput<'_>> {
        let value = self
            .0
            .try_into()
            .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
        Ok(ToSqlOutput::from(value))
    }
}

pub(crate) fn get_unsigned<T>(row: &Row<'_>, column: usize) -> rusqlite::Result<T>
where
    T: TryFrom<i64>,
    T::Error: Error + Send + Sync + 'static,
{
    let value = row.get::<_, i64>(column)?;
    value.try_into().map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(column, Type::Integer, Box::new(error))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::{Connection, params};

    #[test]
    fn rejects_unsigned_values_outside_sqlite_integer_range() -> rusqlite::Result<()> {
        let db = Connection::open_in_memory()?;
        assert!(
            db.query_row("SELECT ?", params![SqlUnsigned(u64::MAX)], |r| r
                .get::<_, i64>(0))
                .is_err()
        );
        assert!(
            db.query_row("SELECT -1", [], |r| get_unsigned::<u64>(r, 0))
                .is_err()
        );
        assert_eq!(
            db.query_row("SELECT ?", params![SqlUnsigned(7_u64)], |r| get_unsigned::<
                u64,
            >(
                r, 0
            ))?,
            7
        );
        Ok(())
    }
}
