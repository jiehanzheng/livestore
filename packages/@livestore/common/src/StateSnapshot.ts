import { Schema } from '@livestore/utils/effect'

import type { SqliteDb } from './adapter-types.ts'
import type { PullItem } from './ClientSessionLeaderThreadProxy.ts'
import type { MigrationsReport } from './defs.ts'
import { ProjectionIdentity, isSameProjection } from './ProjectionIdentity.ts'
export { ProjectionIdentity, getProjectionIdentity, isSameProjection } from './ProjectionIdentity.ts'

/** Identifies one completed projection within one serving leader's lifetime. */
export const PROOF_VERSION = 2
export const Provenance = Schema.Struct({
  proofVersion: Schema.Literal(PROOF_VERSION),
  ownerId: Schema.String,
  transitionId: Schema.String,
  projection: ProjectionIdentity,
})
export type Provenance = typeof Provenance.Type

export type AdmissionRequest = {
  readonly expectedProjection: ProjectionIdentity
  readonly candidate: Provenance | undefined
}

export type Admission =
  | { readonly _tag: 'Accepted'; readonly provenance: Provenance }
  | { readonly _tag: 'StaleSnapshot'; readonly provenance: Provenance; readonly snapshot: Uint8Array<ArrayBuffer> }

export type OpenSessionFrame =
  | (Admission & { readonly migrationsReport: MigrationsReport; readonly persisted?: true | undefined })
  | { readonly _tag: 'Pull'; readonly item: typeof PullItem.Type }

// Disk images carry no serving authority. A leader admits each in-memory session after importing its snapshot.
const admitted = new WeakMap<SqliteDb, Provenance>()
export const readProvenance = (db: SqliteDb): Provenance | undefined => admitted.get(db)
export const writeProvenance = (db: SqliteDb, provenance: Provenance): void => {
  admitted.set(db, provenance)
}

export const isEqual = (left: Provenance | undefined, right: Provenance): boolean =>
  left?.proofVersion === right.proofVersion &&
  left.ownerId === right.ownerId &&
  left.transitionId === right.transitionId &&
  isSameProjection(left.projection, right.projection)
