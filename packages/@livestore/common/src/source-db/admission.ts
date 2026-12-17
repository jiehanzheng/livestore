import { Effect } from '@livestore/utils/effect'

import { bindFreshSource, consumeFreshSource } from './freshness.ts'
import * as Format from './format.ts'
import { sourceLifecycle } from './lifecycle.ts'
import { hasRetainedSourceNamespace } from './namespace.ts'
import type { SourceOwner } from './owner.ts'
import { fenceSource, type SourceHandle } from './role.ts'
import { listSourceTables } from './schema.ts'

const initializedBrand: unique symbol = Symbol('InitializedSource')
export interface InitializedSource {
  readonly [initializedBrand]: true
  readonly formatVersion: number
}
const initialized = new WeakMap<InitializedSource, { source: SourceHandle; epoch: number }>()

/** The only successful initialization-proof registry; allocation permits do not enter this registry. */
const bindInitialized = (source: SourceHandle, formatVersion: number): InitializedSource => {
  const proof = Object.freeze({ [initializedBrand]: true as const, formatVersion })
  initialized.set(proof, { source, epoch: source[sourceLifecycle].epoch })
  return proof
}

/** Run before STATE allocation. Native namespace creation is part of the genuine host transaction. */
export const initializeSource = (owner: SourceOwner) =>
  Effect.gen(function* () {
    const epoch = owner.handle[sourceLifecycle].epoch
    if (owner.persistence.kind === 'native-shared-host' && (yield* owner.persistence.host.inTransaction) === true) {
      // A nested host callback has only staged writes; it cannot mint a successful durable initialization proof.
      return yield* owner.write(() =>
        Effect.fail(
          fenceSource(
            owner.handle,
            'initialize',
            'SOURCE initialization must finish its outer native host transaction before STATE admission',
          ),
        ),
      )
    }
    let formatVersion: number
    if (owner.fresh !== undefined) {
      if (owner.persistence.kind === 'independent') {
        formatVersion = yield* Format.initialize(owner.persistence.database, owner.fresh)
      } else {
        yield* consumeFreshSource(owner.handle, owner.fresh)
        formatVersion = yield* owner.write((transaction) => Format.initializeWithinTransaction(transaction, epoch))
      }
    } else if (owner.persistence.kind === 'native-shared-host') {
      formatVersion = yield* owner.write((transaction) =>
        Effect.gen(function* () {
          const tables = yield* listSourceTables(transaction)
          if (hasRetainedSourceNamespace(tables) === true) return yield* Format.read(transaction)
          const fresh = bindFreshSource(owner.handle, {
            storageName: owner.storageName,
            kind: 'exclusive-native-source-namespace',
            isHeld: () => owner.handle[sourceLifecycle].phase === 'open',
          })
          yield* consumeFreshSource(owner.handle, fresh)
          return yield* Format.initializeWithinTransaction(transaction, epoch)
        }),
      )
    } else {
      formatVersion = yield* Format.read(owner.handle)
    }
    if (epoch !== owner.handle[sourceLifecycle].epoch || owner.handle[sourceLifecycle].phase !== 'open') {
      return yield* Effect.fail(fenceSource(owner.handle, 'initialize', 'SOURCE owner changed during initialization'))
    }
    return bindInitialized(owner.handle, formatVersion)
  })

/** Revalidation is read-only; a copied token, foreign handle or changed owner cannot authorize STATE. */
export const assertInitialized = (source: SourceHandle, proof: InitializedSource) =>
  Effect.gen(function* () {
    const binding = initialized.get(proof)
    if (
      binding === undefined ||
      binding.source !== source ||
      binding.epoch !== source[sourceLifecycle].epoch ||
      source[sourceLifecycle].phase !== 'open'
    ) {
      return yield* Effect.fail(
        fenceSource(source, 'admit', 'Missing, stale or foreign successful SOURCE initialization proof'),
      )
    }
    const formatVersion = yield* Format.read(source)
    if (binding.epoch !== source[sourceLifecycle].epoch || source[sourceLifecycle].phase !== 'open') {
      return yield* Effect.fail(
        fenceSource(source, 'admit', 'SOURCE owner changed during initialization-proof revalidation'),
      )
    }
    return formatVersion
  })
