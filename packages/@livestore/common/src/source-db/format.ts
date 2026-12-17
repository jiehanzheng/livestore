import { Effect } from '@livestore/utils/effect'

import { LegacyStorageFormatError } from '../errors.ts'
import * as EventSequenceNumber from '../schema/EventSequenceNumber/mod.ts'
import {
  eventlogSystemTables,
  SYNC_STATUS_TABLE,
} from '../schema/state/sqlite/system-tables/eventlog-tables.ts'
import { liveStoreStorageFormatVersion } from '../version.ts'
import { consumeFreshSource, type FreshSource } from './freshness.ts'
import { sourceLifecycle } from './lifecycle.ts'
import { hasRetainedSourceNamespace } from './namespace.ts'
import { fenceSource, SourceDbError, type SourceDb, type SourceHandle, type SourceTransaction } from './role.ts'
import { createSourceSchema, listSourceTables, sourceSchemaStatements } from './schema.ts'

const refuse = (reason: string, actualFormatVersion?: number) =>
  new SourceDbError({
    operation: 'source-format',
    cause: new LegacyStorageFormatError({
      expectedFormatVersion: liveStoreStorageFormatVersion,
      ...(actualFormatVersion === undefined ? {} : { actualFormatVersion }),
      reason,
    }),
  })

/** Read-only validation of the existing SOURCE format, with no retained-data initialization. */
export const read = (source: SourceHandle): Effect.Effect<number, SourceDbError> =>
  Effect.gen(function* () {
    const tables = yield* listSourceTables(source)
    if (eventlogSystemTables.every((table) => tables.has(table.sqliteDef.name)) === false) {
      return yield* Effect.fail(refuse('Existing source lacks a complete current-format schema'))
    }
    const rows = yield* source.select<Record<string, unknown>>(`SELECT head, backendId FROM ${SYNC_STATUS_TABLE}`)
    const row = rows[0]
    if (
      rows.length !== 1 || row === undefined || typeof row.head !== 'number' ||
      !Number.isSafeInteger(row.head) || row.head < 0 ||
      (row.backendId !== null && typeof row.backendId !== 'string')
    ) return yield* Effect.fail(refuse('Existing source has an invalid sync status'))
    return liveStoreStorageFormatVersion
  })

export const initialize = (source: SourceDb, fresh: FreshSource): Effect.Effect<number, SourceDbError> =>
  Effect.gen(function* () {
    const epoch = source[sourceLifecycle].epoch
    // A failed initialization consumes its physical freshness permit too; retained emptiness is not freshness.
    yield* consumeFreshSource(source, fresh)
    // SQLite persists one change-counter increment per upstream DDL statement. Only the exclusive
    // allocator may enter this sequence. A partial schema has no sync row and fails retained admission.
    if ((yield* listSourceTables(source)).size !== 0) return yield* Effect.fail(refuse('SOURCE already exists'))
    for (const sql of [...sourceSchemaStatements(), `INSERT INTO ${SYNC_STATUS_TABLE} (head) VALUES (0)`]) {
      yield* source.transaction((tx) => {
        if (tx[sourceLifecycle].epoch !== epoch || tx[sourceLifecycle].phase !== 'open')
          return Effect.fail(fenceSource(tx, 'initialize', 'SOURCE changed after allocation authorization'))
        return tx.execute(sql)
      })
    }
    return liveStoreStorageFormatVersion
  })

/** One initializer for standalone databases and the native host's reserved SDK namespace. */
export const initializeWithinTransaction = (
  transaction: SourceTransaction,
  epoch: number,
): Effect.Effect<number, SourceDbError> =>
  Effect.gen(function* () {
    // Allocation authorization may precede admission to the physical transaction owner.
    if (transaction[sourceLifecycle].epoch !== epoch || transaction[sourceLifecycle].phase !== 'open') {
      return yield* Effect.fail(fenceSource(transaction, 'initialize', 'SOURCE changed after allocation authorization'))
    }
    const tables = yield* listSourceTables(transaction)
    const retained =
      transaction[sourceLifecycle].namespace === 'durable-object'
        ? hasRetainedSourceNamespace(tables)
        : tables.size !== 0
    if (retained === true)
      return yield* Effect.fail(refuse('Only a newly allocated empty SOURCE namespace may be initialized'))
    yield* createSourceSchema(transaction)
    yield* transaction.execute(`INSERT INTO ${SYNC_STATUS_TABLE} (head) VALUES (?)`, [
      EventSequenceNumber.Client.ROOT.global,
    ])
    return liveStoreStorageFormatVersion
  })
