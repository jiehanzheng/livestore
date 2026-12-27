import { expect, it, vi } from 'vitest'

import { openSnapshotSession, type SqliteDb } from '@livestore/common'
import { Deferred, Effect, Fiber, Stream } from '@livestore/utils/effect'

import { confirmPersistedAdmission } from '../common/browser-environment.ts'
import { makeWorkerShutdown } from './worker-shutdown.ts'

it('releases an elected tab when interrupted before snapshot admission', () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const acquired = yield* Deferred.make<void>()
      const released = Promise.withResolvers<void>()

      const held = new Set<string>()
      const locks = {
        request: async (name: string, options: LockOptions, callback: LockGrantedCallback<unknown>) => {
          if (held.has(name)) return callback(null)
          held.add(name)
          try {
            return await callback({ name, mode: options.mode ?? 'exclusive' })
          } finally {
            held.delete(name)
            released.resolve()

          }
        },
      }
      vi.stubGlobal('navigator', { locks })
      try {
        const first = yield* Effect.gen(function* () {
          const shutdown = yield* makeWorkerShutdown
          const election = yield* shutdown.election('tab')
          expect(yield* election.tryAcquire).toBe(true)
          yield* Deferred.succeed(acquired, undefined)
          yield* Effect.never
        }).pipe(Effect.scoped, Effect.forkChild)
        yield* Deferred.await(acquired)
        yield* Fiber.interrupt(first)
        yield* Effect.promise(() => released.promise)

        const reacquired = yield* Effect.gen(function* () {
          const shutdown = yield* makeWorkerShutdown
          const election = yield* shutdown.election('tab')
          return yield* election.tryAcquire
        }).pipe(Effect.scoped)
        expect(reacquired).toBe(true)
      } finally {
        vi.unstubAllGlobals()
      }
    }),
  ))

it.each([
  { persisted: undefined, required: false, expected: false },
  { persisted: true as const, required: false, expected: true },
  { persisted: true as const, required: true, expected: true },
])('uses only the worker admission to report persistence ($persisted, strict=$required)', ({ persisted, required, expected }) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const projection = { stateSchemaHash: 'schema', projectionRevision: 'v1' }
      const result = yield* openSnapshotSession({
        candidate: undefined,
        expectedProjection: projection,
        makeSqliteDb: () => Effect.succeed({ import: () => {}, close: () => {} } as unknown as SqliteDb),
        open: () => Stream.succeed({
          _tag: 'StaleSnapshot' as const,
          snapshot: new Uint8Array(),
          provenance: { proofVersion: 2 as const, ownerId: 'owner', transitionId: 'transition', projection },
          migrationsReport: { migrations: [] },
          persisted,
        }).pipe(confirmPersistedAdmission(required)),
      })
      expect(result.persisted).toBe(expected)
    }).pipe(Effect.scoped),
  ))
