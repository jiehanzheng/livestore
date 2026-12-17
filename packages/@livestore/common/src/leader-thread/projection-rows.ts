import type { SqliteDb } from '../adapter-types.ts'
import { type LiveStoreSchema, SystemTables } from '../schema/mod.ts'

const sameValue = (left: unknown, right: unknown): boolean =>
  left === right || (left instanceof Uint8Array && right instanceof Uint8Array &&
    left.length === right.length && left.every((value, index) => value === right[index]))

/** Compare derived data only. Migration timestamps belong to the original run and must remain untouched. */
export const sameProjectionRows = (retained: SqliteDb, scratch: SqliteDb, schema: LiveStoreSchema): boolean => {
  for (const { sqliteDef: { name } } of schema.state.sqlite.tables.values()) {
    if (SystemTables.isStateSystemTable(name) && name !== SystemTables.MATERIALIZATION_JOURNAL_META_TABLE) continue
    const table = '"' + name.replaceAll('"', '""') + '"'
    const columns = scratch.select<{ name: string }>(`PRAGMA table_info(${table})`)
    const order = columns.map((_, index) => String(index + 1) + ' COLLATE BINARY').join(', ')
    const pageSize = 512
    for (let offset = 0; ; offset += pageSize) {
      const sql = `SELECT * FROM ${table} ORDER BY ${order} LIMIT ${pageSize} OFFSET ${offset}`
      const expected = scratch.select<Record<string, unknown>>(sql)
      const actual = retained.select<Record<string, unknown>>(sql)
      if (actual.length !== expected.length) return false
      if (expected.some((row, index) => columns.some(({ name }) => !sameValue(row[name], actual[index]![name]))))
        return false
      if (expected.length < pageSize) break
    }
  }
  return true
}
