import {
  LegacyStorageFormatError,
  liveStoreStorageFormatVersion,
  StateSnapshot,
  type MakeSqliteDb,
} from '@livestore/common'
import { getStateDbBaseName, type LiveStoreSchema } from '@livestore/common/schema'
import type { OpfsSourceNamespace } from '@livestore/sqlite-wasm/browser'
import {
  decodeAccessHandlePoolFilename,
  readOpfsSourceInventory,
  HEADER_OFFSET_DATA,
  type WebDatabaseMetadataOpfs,
} from '@livestore/sqlite-wasm/browser'
import { certifyOpfsSourceInventory } from '@livestore/sqlite-wasm/browser/internal-source'
import { isDevEnv } from '@livestore/utils'
import {
  Effect,
  Option,
  Order,
  pipe,
  ReadonlyArray as EffectArray,
  Schedule,
  Schema,
  Stream,
} from '@livestore/utils/effect'
import { Opfs, type WebError } from '@livestore/utils/effect/browser'

import type * as WorkerSchema from './worker-schema.ts'

export class PersistedSqliteError extends Schema.TaggedError<PersistedSqliteError, { readonly brand: unique symbol }>(
  '~@livestore/adapter-web/PersistedSqliteError',
)('PersistedSqliteError', {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export const readPersistedStateDbFromClientSession = Effect.fn(
  '@livestore/adapter-web:readPersistedStateDbFromClientSession',
)(
  function* ({
    storageOptions,
    storeId,
    schema,
    makeSqliteDb,
  }: {
    storageOptions: WorkerSchema.StorageType
    storeId: string
    schema: LiveStoreSchema
    makeSqliteDb: (input: { _tag: 'in-memory' }) => ReturnType<MakeSqliteDb>
  }) {
    yield* discoverPersistedSource({ storageOptions, storeId })
    const accessHandlePoolDirString = yield* sanitizeOpfsDir(storageOptions.directory, storeId)

    const accessHandlePoolDirHandle = yield* Opfs.getDirectoryHandleByPath(accessHandlePoolDirString)

    const stateDbFileName = `/${getStateDbFileName(schema)}`

    const opfs = yield* Opfs.Opfs
    const handlesStream = opfs.values(accessHandlePoolDirHandle)

    const stateDbFileOption = yield* handlesStream.pipe(
      Stream.filter((handle): handle is FileSystemFileHandle => handle.kind === 'file'),
      Stream.mapEffect(
        (fileHandle) =>
          Effect.gen(function* () {
            const file = yield* opfs.getFile(fileHandle)
            // A leader can change the backing file after getFile(), invalidating this File.
            // Keep read failures recoverable so adapter boot can request a leader snapshot.
            const fileName = yield* Effect.tryPromise({
              try: () => decodeAccessHandlePoolFilename(file),
              catch: (cause) =>
                new PersistedSqliteError({ message: 'Could not read persisted state file header', cause }),
            })
            return { file, fileName }
          }),
        { concurrency: 'unbounded' },
      ),
      Stream.filter(({ fileName }) => fileName === stateDbFileName),
      Stream.runFirst,
    )

    if (Option.isNone(stateDbFileOption) === true) {
      return yield* new PersistedSqliteError({
        message: `State database file not found in client session (expected '${stateDbFileName}' in '${accessHandlePoolDirString}')`,
      })
    }

    const stateDbBuffer = yield* Effect.tryPromise({
      try: () => stateDbFileOption.value.file.slice(HEADER_OFFSET_DATA).arrayBuffer(),
      catch: (cause) => new PersistedSqliteError({ message: 'Could not read persisted state snapshot', cause }),
    })

    // Given the access handle pool always eagerly creates files with empty non-header data,
    // we want to return undefined if the file exists but is empty
    if (stateDbBuffer.byteLength === 0) {
      return yield* new PersistedSqliteError({
        message: `State database file is empty in client session (expected '${stateDbFileName}' in '${accessHandlePoolDirString}')`,
      })
    }

    const snapshot = new Uint8Array(stateDbBuffer)
    const sqliteDb = yield* Effect.acquireRelease(
      makeSqliteDb({ _tag: 'in-memory' }).pipe(
        Effect.tap((db) =>
          Effect.try({
            try: () => {
              db.import(snapshot)
              // Cache bytes have no source authority; the leader validates them during admission.
              const provenance = StateSnapshot.readProvenance(db)
              return (
                provenance !== undefined &&
                StateSnapshot.isSameProjection(provenance.projection, StateSnapshot.getProjectionIdentity(schema))
              )
            },
            catch: (cause) => new PersistedSqliteError({ message: 'Could not load persisted state snapshot', cause }),
          }).pipe(
            Effect.filterOrFail(
              (completed) => completed,
              () =>
                new PersistedSqliteError({
                  message: 'Persisted state rebuild is incomplete; waiting for leader recovery',
                }),
            ),
            // A failed acquisition has no scope finalizer yet, so release it here.
            Effect.onError(() => Effect.sync(() => db.close())),
          ),
        ),
      ),
      (db) => Effect.sync(() => db.close()),
    )

    return { sqliteDb, snapshotByteLength: snapshot.byteLength }
  },
  Effect.logWarnIfTakesLongerThan({
    duration: 1000,
    label: '@livestore/adapter-web:readPersistedStateDbFromClientSession',
  }),
  Effect.withPerformanceMeasure('@livestore/adapter-web:readPersistedStateDbFromClientSession'),
)

export const resetPersistedDataFromClientSession = Effect.fn(
  '@livestore/adapter-web:resetPersistedDataFromClientSession',
)(
  function* ({ storageOptions, storeId }: { storageOptions: WorkerSchema.StorageType; storeId: string }) {
    const directory = yield* sanitizeOpfsDir(storageOptions.directory, storeId)
    yield* Opfs.remove(directory, { recursive: true }).pipe(
      // We ignore NotFoundError here as it may not exist or have already been deleted
      Effect.catchTag('NotFoundError', () => Effect.void),
    )
  },
  Effect.retry({
    schedule: Schedule.exponentialBackoff10Sec,
  }),
)

export const sanitizeOpfsDir = Effect.fn('@livestore/adapter-web:sanitizeOpfsDir')(function* (
  directory: string | undefined,
  storeId: string,
) {
  if (directory === undefined || directory === '' || directory === '/') {
    return `livestore-${storeId}@${liveStoreStorageFormatVersion}`
  }

  if (directory.includes('/') === true) {
    return yield* new PersistedSqliteError({
      message: `Nested directories are not yet supported ('${directory}')`,
    })
  }

  return `${directory}@${liveStoreStorageFormatVersion}`
})

// A directory entry is durable without a partial marker payload. Only the first
// owner may create it, and a successor must hold the same namespace to resume.
const SOURCE_INITIALIZATION_MARKER = '.livestore-source-initializing-v1'

/** Discover before opening either database: pool creation would erase the distinction between absent and empty source. */
export const discoverPersistedSource = Effect.fn('@livestore/adapter-web:discoverPersistedSource')(function* ({
  storageOptions,
  storeId,
  namespace,
}: {
  storageOptions: WorkerSchema.StorageType
  storeId: string
  namespace?: OpfsSourceNamespace
}) {
  const directory = yield* sanitizeOpfsDir(storageOptions.directory, storeId)
  const certify = (sourceWasAbsent: boolean, resumeInitialization = false) =>
    namespace === undefined
      ? undefined
      : certifyOpfsSourceInventory(namespace, directory, sourceWasAbsent, resumeInitialization)
  if (namespace !== undefined && (namespace.directory !== directory || namespace.isHeld() === false)) {
    return yield* Effect.die(new Error('OPFS discovery requires its exact live namespace authority'))
  }
  const storageBase = directory.slice(0, directory.lastIndexOf('@'))
  const unreadableStorage = () =>
    new LegacyStorageFormatError({
      expectedFormatVersion: liveStoreStorageFormatVersion,
      storageBase,
      reason: 'Cannot prove source origin from unreadable OPFS storage',
    })
  const opfs = yield* Opfs.Opfs
  const root = yield* opfs.getRootDirectoryHandle.pipe(Effect.mapError(unreadableStorage))
  const entries = yield* opfs.values(root).pipe(Stream.runCollect, Effect.mapError(unreadableStorage))
  // Refuse mixed roots too: an empty new root must not hide retained legacy source.
  if (entries.some((entry) => entry.name === `${storageBase}@6`) === true) {
    return yield* new LegacyStorageFormatError({
      expectedFormatVersion: liveStoreStorageFormatVersion,
      actualFormatVersion: 6,
      storageBase,
      reason: 'Legacy OPFS storage requires explicit migration before opening this store',
    })
  }
  const exists = entries.some((entry) => entry.kind === 'directory' && entry.name === directory)
  if (exists === false && namespace === undefined) return { sourceIsNew: true }
  const current = yield* opfs
    .getDirectoryHandle(root, directory, { create: !exists })
    .pipe(Effect.mapError(unreadableStorage))
  const { entries: currentEntries, filenames } = yield* readOpfsSourceInventory(current).pipe(
    Effect.mapError(
      () =>
        new LegacyStorageFormatError({
          expectedFormatVersion: liveStoreStorageFormatVersion,
          storageBase,
          reason: 'Cannot prove source origin from unreadable OPFS pool metadata',
        }),
    ),
  )
  const sourceIsNew = filenames.includes('/eventlog.db') === false
  const marker = currentEntries.find((entry) => entry.name === SOURCE_INITIALIZATION_MARKER)
  if (marker !== undefined) {
    if (marker.kind !== 'directory') return yield* unreadableStorage()
    const contents = yield* opfs
      .values(marker as FileSystemDirectoryHandle)
      .pipe(Stream.runFirst, Effect.mapError(unreadableStorage))
    if (Option.isSome(contents) === true || filenames.filter((name) => name === '/eventlog.db').length > 1)
      return yield* unreadableStorage()
  }
  if (sourceIsNew === true && currentEntries.some((entry) => entry.kind === 'directory' && entry !== marker) === true) {
    return yield* new LegacyStorageFormatError({
      expectedFormatVersion: liveStoreStorageFormatVersion,
      storageBase,
      reason: 'Retained OPFS directories exist without the authoritative eventlog',
    })
  }
  if (sourceIsNew === true && filenames.some((name) => name !== '') === true) {
    return yield* new LegacyStorageFormatError({
      expectedFormatVersion: liveStoreStorageFormatVersion,
      storageBase,
      reason: 'Retained database associations exist without the authoritative eventlog',
    })
  }
  if (namespace !== undefined && sourceIsNew === true && marker === undefined) {
    yield* opfs
      .getDirectoryHandle(current, SOURCE_INITIALIZATION_MARKER, { create: true })
      .pipe(Effect.mapError(unreadableStorage))
  }
  const inventory = certify(sourceIsNew, marker !== undefined)
  const finishInitialization =
    namespace !== undefined && (sourceIsNew === true || marker !== undefined)
      ? opfs.removeEntry(current, SOURCE_INITIALIZATION_MARKER).pipe(Effect.mapError(unreadableStorage))
      : undefined
  return {
    sourceIsNew,
    ...(inventory === undefined ? {} : { inventory }),
    ...(finishInitialization === undefined ? {} : { finishInitialization }),
  }
})

export const getStateDbFileName = (schema: LiveStoreSchema) => `${getStateDbBaseName(schema)}.db`

export const MAX_ARCHIVED_STATE_DBS_IN_DEV = 3
export const ARCHIVE_DIR_NAME = 'archive'

/**
 * Cleanup old state database files after successful migration.
 * This prevents OPFS file pool capacity from being exhausted by accumulated schema files.
 *
 * @param vfs - The AccessHandlePoolVFS instance for safe file operations
 * @param currentSchema - Current schema (to avoid deleting the active database)
 */
export const cleanupOldStateDbFiles: (options: {
  vfs: WebDatabaseMetadataOpfs['vfs']
  currentSchema: LiveStoreSchema
  opfsDirectory: string
}) => Effect.Effect<
  void,
  // All the following errors could actually happen:
  | WebError.AbortError
  | WebError.DataCloneError
  | WebError.EvalError
  | WebError.InvalidModificationError
  | WebError.InvalidStateError
  | WebError.NoModificationAllowedError
  | WebError.NotAllowedError
  | WebError.NotFoundError
  | WebError.QuotaExceededError
  | WebError.RangeError
  | WebError.ReferenceError
  | WebError.SecurityError
  | WebError.TypeError
  | WebError.TypeMismatchError
  | WebError.URIError
  | WebError.UnknownError
  | Opfs.OpfsError
  | PersistedSqliteError,
  Opfs.Opfs
> = Effect.fn('@livestore/adapter-web:cleanupOldStateDbFiles')(function* ({ vfs, currentSchema, opfsDirectory }) {
  const isDev = isDevEnv()
  const currentDbFileName = getStateDbFileName(currentSchema)
  const currentPath = `/${currentDbFileName}`

  const allPaths = yield* Effect.sync(() => vfs.getTrackedFilePaths())
  const oldStateDbPaths = allPaths.filter(
    (path) => path.startsWith('/state') && path.endsWith('.db') && path !== currentPath,
  )

  if (oldStateDbPaths.length === 0) {
    yield* Effect.logDebug('No old database files found')
    return
  }

  const absoluteArchiveDirName = `${opfsDirectory}/${ARCHIVE_DIR_NAME}`
  if (isDev === true && (yield* Opfs.exists(absoluteArchiveDirName)) === false)
    yield* Opfs.makeDirectory(absoluteArchiveDirName)

  for (const path of oldStateDbPaths) {
    const fileName = path.startsWith('/') === true ? path.slice(1) : path

    if (isDev === true) {
      const archiveFileData = yield* vfs.readFilePayload(fileName)

      const archiveFileName = `${Date.now()}-${fileName}`
      const archivePath = `${opfsDirectory}/archive/${archiveFileName}`
      const archiveData = new Uint8Array(archiveFileData)

      // Prefer writeFile (atomic) when createWritable is available (Chrome, Firefox, Safari 26+),
      // fall back to syncWriteFile (non-atomic) for Safari 18.x compatibility.
      // TODO: Remove feature detection and use writeFile directly when Safari >= 26 is widely available.
      const supportsCreateWritable =
        typeof FileSystemFileHandle !== 'undefined' && 'createWritable' in FileSystemFileHandle.prototype

      if (supportsCreateWritable === true) {
        yield* Opfs.writeFile(archivePath, archiveData)
      } else {
        yield* Opfs.syncWriteFile(archivePath, archiveData)
      }
    }

    const vfsResultCode = yield* Effect.try({
      try: () => vfs.jDelete(fileName, 0),
      catch: (cause) =>
        new PersistedSqliteError({ message: `Failed to delete old state database file: ${fileName}`, cause }),
    })

    // 0 indicates a successful result in SQLite.
    // See https://www.sqlite.org/c3ref/c_abort.html
    if (vfsResultCode !== 0) {
      return yield* new PersistedSqliteError({
        message: `Failed to delete old state database file: ${fileName}, got result code: ${vfsResultCode}`,
      })
    }

    yield* Effect.logDebug(`Deleted old state database file: ${fileName}`)
  }

  if (isDev === true) {
    yield* pruneArchiveDirectory({
      archiveDirectory: absoluteArchiveDirName,
      keep: MAX_ARCHIVED_STATE_DBS_IN_DEV,
    })
  }
})

const pruneArchiveDirectory = Effect.fn('@livestore/adapter-web:pruneArchiveDirectory')(function* ({
  archiveDirectory,
  keep,
}: {
  archiveDirectory: string
  keep: number
}) {
  const archiveDirHandle = yield* Opfs.getDirectoryHandleByPath(archiveDirectory)
  const opfs = yield* Opfs.Opfs
  const handlesStream = opfs.values(archiveDirHandle)
  const filesWithMetadata = yield* handlesStream.pipe(
    Stream.filter((handle): handle is FileSystemFileHandle => handle.kind === 'file'),
    Stream.mapEffect((fileHandle) => Opfs.getMetadata(fileHandle)),
    Stream.runCollect,
  )
  const filesToDelete = pipe(
    filesWithMetadata,
    // oxlint-disable-next-line eslint-plugin-unicorn(no-array-sort) -- EffectArray has no toSorted helper in the current Effect version; sort returns a sorted copy.
    EffectArray.sort(Order.mapInput(Order.Number, (entry: { lastModified: number }) => entry.lastModified)),
    EffectArray.drop(keep),
  )

  if (filesToDelete.length === 0) return

  yield* Effect.forEach(filesToDelete, ({ name }) => opfs.removeEntry(archiveDirHandle, name))

  yield* Effect.logDebug(`Pruned ${filesToDelete.length} old database file(s) from archive directory`)
})
