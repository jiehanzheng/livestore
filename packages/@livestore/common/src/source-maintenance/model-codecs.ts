import { Schema } from '@livestore/utils/effect'

import type {
  ApplicationBinding,
  CaptureLimits,
  PrefixCoverage,
} from './types.ts'

export const captureLimitsCodec: Schema.Codec<CaptureLimits> = Schema.Struct({
  maxRows: Schema.Finite,
  maxBytes: Schema.Finite,
  maxRowBytes: Schema.Finite,
  pageSize: Schema.Finite,
})
export const applicationBindingCodec: Schema.Codec<ApplicationBinding> = Schema.Struct({
  operationId: Schema.String,
  context: Schema.Json,
})
export const sourceSnapshotCodec = Schema.Struct({
  formatVersion: Schema.Finite,
  backendId: Schema.NullOr(Schema.String),
  acknowledgedHead: Schema.Finite,
  rows: Schema.Finite,
  rowDigest: Schema.String,
  eventDigest: Schema.String,
  clearedMetadataRowDigest: Schema.String,
  schemaDigest: Schema.String,
})
export const prefixCoverageCodec: Schema.Codec<PrefixCoverage> = Schema.Struct({
  acknowledgedHead: Schema.Finite,
  provenThrough: Schema.Finite,
  status: Schema.Literals(['complete', 'incomplete', 'conflicting']),
  digest: Schema.String,
  reason: Schema.NullOr(Schema.String),
})
const headerCodec = Schema.Struct({
  contract: Schema.Literal('livestore-source-recovery-v2'),
  binding: applicationBindingCodec,
  formatVersion: Schema.Finite,
  backendId: Schema.NullOr(Schema.String),
  acknowledgedHead: Schema.Finite,
  schemaDigest: Schema.String,
  limits: captureLimitsCodec,
  provenance: Schema.Json,
})
export const captureReceiptCodec = Schema.Struct({
  header: headerCodec,
  snapshot: sourceSnapshotCodec,
  coverage: prefixCoverageCodec,
  chunks: Schema.Finite,
  bytes: Schema.Finite,
  captureDigest: Schema.String,
  closure: Schema.Literal('joined-maintenance-owner'),
})
/** Raw rows stay unknown until the single existing stock row guard/decoder checks them. */
export const captureChunkInputCodec = Schema.Struct({
  index: Schema.Finite,
  rows: Schema.Array(Schema.Unknown),
  bytes: Schema.Finite,
  digest: Schema.String,
})

// Legacy metadata is understood only by the offline reader. No legacy receipt enters adoption.
const { formatVersion: _oldFormat, ...snapshotFields } = sourceSnapshotCodec.fields
const { formatVersion: _headerFormat, ...headerFields } = headerCodec.fields
const sourceIdentity = Schema.Struct({ formatVersion: Schema.Finite, incarnation: Schema.String })
export const legacyReceiptCodec = Schema.Struct({
  ...captureReceiptCodec.fields,
  header: Schema.Struct({ ...headerFields, contract: Schema.Literal('livestore-source-recovery-v1'), sourceIdentity }),
  snapshot: Schema.Struct({ ...snapshotFields, sourceIdentity }),
})
