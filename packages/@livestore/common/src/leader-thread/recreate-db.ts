import { Effect, Queue } from '@livestore/utils/effect'
import { nanoid } from '@livestore/utils/nanoid'

import type { MigrationsReport } from '../defs.ts'
import * as EventlogSqliteDb from '../EventlogSqliteDb.ts'
import {
  type BootStatus,
  type MaterializeError,
  migrateDb,
  rematerializeFromEventlog,
  type SqliteDb,
  SqliteError,
  UnknownError,
} from '../index.ts'
import * as MaterializationJournal from '../MaterializationJournal.ts'
import type { LiveStoreSchema } from '../schema/mod.ts'
import { EventSequenceNumber, SystemTables } from '../schema/mod.ts'
import type { SourceDbError } from '../source-db/role.ts'
import * as SourceAdmission from '../source-db/admission.ts'
import * as StateHead from '../StateHead.ts'
import * as StateSqliteDb from '../StateSqliteDb.ts'
import { configureConnection } from './connection.ts'
import * as Eventlog from './eventlog.ts'
import type { MaterializeEvent } from './types.ts'
import { STATE_REBUILD_BATCH_SIZE_DEFAULT } from './types.ts'

export const hasCompletedState = (
  db: SqliteDb,
  { sourceHead }: { sourceHead: EventSequenceNumber.Client.Composite },
): boolean => {
  try {
    const tableNames = new Set(db.select<{ name: string }>('SELECT name FROM sqlite_master').map((row) => row.name))
    if (SystemTables.stateSystemTables.every((table) => tableNames.has(table.sqliteDef.name)) === false) return false
    // A crash between independent commits can leave a valid stock marker but a different rebase generation.
    return (
      db.select(`SELECT id FROM ${SystemTables.REBUILD_META_TABLE} WHERE id = 1`).length === 1 &&
      EventSequenceNumber.Client.isEqual(StateHead.readFromDb(db), sourceHead)
    )
  } catch {
    // Derived bytes are disposable: unreadable proof/head metadata requires replay from the validated source.
    return false
  }
}

export const markStateAsCompleted = (db: SqliteDb): Effect.Effect<void, SqliteError> =>
  Effect.try({
    try: () => db.execute(`INSERT OR IGNORE INTO ${SystemTables.REBUILD_META_TABLE} (id) VALUES (1)`),
    catch: (cause) => new SqliteError({ cause }),
  })

export const recreateDb = ({
  schema,
  initializedSource,
  bootStatusQueue,
  materializeEvent,
  stateRebuildBatchSize = STATE_REBUILD_BATCH_SIZE_DEFAULT,
}: {
  schema: LiveStoreSchema
  initializedSource: SourceAdmission.InitializedSource
  bootStatusQueue: Queue.Queue<BootStatus>
  materializeEvent: MaterializeEvent
  stateRebuildBatchSize?: number
}): Effect.Effect<
  { migrationsReport: MigrationsReport },
  UnknownError | MaterializeError | MaterializationJournal.MaterializationJournalError | SqliteError | SourceDbError,
  EventlogSqliteDb.EventlogSqliteDb | StateSqliteDb.StateSqliteDb
> =>
  Effect.gen(function* () {
    const dbState = yield* StateSqliteDb.StateSqliteDb
    const source = yield* EventlogSqliteDb.EventlogSqliteDb
    yield* SourceAdmission.assertInitialized(source.handle, initializedSource)
    const hookContext = Object.freeze({ attemptId: nanoid() })
    const hooks = schema.state.sqlite.migrations.hooks

    yield* Effect.addFinalizer(
      Effect.fn('recreateDb:finalizer')(function* (ex) {
        if (ex._tag === 'Failure') dbState.destroy()
      }),
    )

    yield* configureConnection(dbState, { foreignKeys: true })

    // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- user hook errors are immediately normalized to LiveStore UnknownError
    yield* Effect.trySyncOrPromiseOrEffect(() => hooks?.init?.(dbState, hookContext)).pipe(
      UnknownError.mapToUnknownError,
    )

    const migrationsReport = yield* migrateDb({
      db: dbState,
      schema,
      onProgress: ({ done, total }) => Queue.offer(bootStatusQueue, { stage: 'migrating', progress: { done, total } }),
    })

    // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- user hook errors are immediately normalized to LiveStore UnknownError
    yield* Effect.trySyncOrPromiseOrEffect(() => hooks?.pre?.(dbState, hookContext)).pipe(
      UnknownError.mapToUnknownError,
    )

    yield* rematerializeFromEventlog({
      dbState,
      schema,
      materializeEvent,
      batchSize: stateRebuildBatchSize,
      onProgress: ({ done, total }) =>
        Queue.offer(bootStatusQueue, { stage: 'rehydrating', progress: { done, total } }),
    })

    // Replay includes confirmed source events, but only retained pending work needs rollback records.
    const dbEventlog = yield* EventlogSqliteDb.EventlogSqliteDb
    const journal = yield* MaterializationJournal.make
    yield* journal.discardUpTo(
      EventSequenceNumber.Client.Composite.make({
        global: yield* Eventlog.getBackendHeadFromDb(dbEventlog.handle),
        client: 0,
      }),
    )

    const post = hooks?.post
    if (post !== undefined) {
      // The post hook observes replay before publication. Its witness must
      // still describe the initialized SOURCE that this leader holds.
      yield* SourceAdmission.assertInitialized(source.handle, initializedSource)
      // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- user hook errors are immediately normalized to LiveStore UnknownError
      yield* Effect.trySyncOrPromiseOrEffect(() => post.call(hooks, dbState, hookContext)).pipe(
        UnknownError.mapToUnknownError,
      )
    }

    // Keep this out of finalizers, which also run on failure and interruption.
    yield* SourceAdmission.assertInitialized(source.handle, initializedSource)
    yield* markStateAsCompleted(dbState)
    yield* SourceAdmission.assertInitialized(source.handle, initializedSource)

    return { migrationsReport }
  }).pipe(
    Effect.scoped, // NOTE we're closing the scope here so finalizers are called when the effect is done
    Effect.withSpan('@livestore/common:leader-thread:recreateDb'),
    Effect.withPerformanceMeasure('@livestore/common:leader-thread:recreateDb'),
  )
