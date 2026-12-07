// Keep multi-query release evidence on one SQLite WAL snapshot while sync continues.
export async function withReadSnapshot(sql, read) {
  sql.exec('BEGIN');
  try {
    return await read();
  } finally {
    sql.exec('ROLLBACK');
  }
}
