import path from 'node:path'

import { type BootStatus, type SqliteDb, SqliteDbHelper } from '@livestore/common'
import { Eventlog, LeaderPersistence, makeMaterializeEvent, recreateDb } from '@livestore/common/leader-thread'
import { EventSequenceNumber, LiveStoreEvent } from '@livestore/common/schema'
import { loadSqlite3Wasm } from '@livestore/sqlite-wasm/load-wasm'
import { reserveNodeSource, sqliteDbFactory } from '@livestore/sqlite-wasm/node'
import { Effect, Queue } from '@livestore/utils/effect'
import { PlatformNode } from '@livestore/utils/node'

import { ownSource, events, makeSqliteServicesLayer, schema } from './fixture.ts'

const [directory, boundary] = process.argv.slice(2)
if (directory === undefined || boundary === undefined) throw new Error('Expected directory and crash boundary')

if (!boundary.startsWith('crash-')) {
  const { mock } = await import('node:test')
  mock.timers.enable({ apis: ['Date'], now: 1700000000000 })
}

await Effect.runPromise(
  Effect.gen(function* () {
    const sqlite3 = yield* Effect.promise(() => loadSqlite3Wasm())
    const makeSqliteDb = yield* sqliteDbFactory({ sqlite3 })
    const rawState = yield* Effect.acquireRelease(
      makeSqliteDb({ _tag: 'fs', directory, fileName: 'state.db' }),
      (db) => Effect.sync(() => db.close()),
    )
    const rawEventlog = yield* makeSqliteDb({
      _tag: 'fs',
      directory,
      fileName: 'eventlog.db',
      sourceCreation: reserveNodeSource(path.join(directory, 'eventlog.db')),
    })
    let armed = false
    const crash = () => process.kill(process.pid, 'SIGKILL')
    const dbState: SqliteDb = {
      ...rawState,
      execute: SqliteDbHelper.makeExecute((...args) => {
        if (armed === true && boundary === 'crash-before-state' && args[0] === 'COMMIT') crash()
        const result = rawState.execute(...args)
        if (armed === true && boundary === 'crash-after-state' && args[0] === 'COMMIT') crash()
        return result
      }),
    }
    const dbEventlog: SqliteDb = {
      ...rawEventlog,
      execute: SqliteDbHelper.makeExecute((...args) => {
        const result = rawEventlog.execute(...args)
        if (armed === true && boundary === 'crash-after-eventlog' && args[0] === 'COMMIT') crash()
        return result
      }),
    }
    const source = yield* ownSource(dbEventlog, rawEventlog.metadata.sourceCreation)
    const initializedSource = yield* Eventlog.initializeSource(source)
    const services = makeSqliteServicesLayer({ dbState, source })
    const materializeEvent = yield* makeMaterializeEvent({ schema }).pipe(Effect.provide(services))
    const bootStatusQueue = yield* Queue.unbounded<BootStatus>()
    yield* recreateDb({ initializedSource, schema, bootStatusQueue, materializeEvent }).pipe(Effect.provide(services))
    const persistence = yield* LeaderPersistence.make({ materializeEvent, schema }).pipe(Effect.provide(services))
    const todo = (id: string, rebaseGeneration: number) =>
      LiveStoreEvent.Client.Encoded.make({
        name: events.todoCreated.name,
        args: { id, text: id },
        seqNum: EventSequenceNumber.Client.Composite.make({ global: 1, client: 0, rebaseGeneration }),
        parentSeqNum: EventSequenceNumber.Client.ROOT,
        clientId: 'test',
        sessionId: 'test-session',
      })
    if (boundary === 'empty') return
    const original = todo('original', 0)
    const replacement = todo('replacement', 1)
    yield* persistence.persistLocal({ events: [original] })
    if (boundary === 'pending') return
    armed = true
    yield* persistence.persistUpstream({
      events: [replacement],
      rollbackEvents: [original],
      pulledEvents: [],
      confirmedEvents: [],
      backendHead: EventSequenceNumber.Client.ROOT,
    })
    if (boundary !== 'rebased') throw new Error(`Did not reach ${boundary}`)
  }).pipe(Effect.provide(PlatformNode.NodeFileSystem.layer), Effect.scoped),
)
