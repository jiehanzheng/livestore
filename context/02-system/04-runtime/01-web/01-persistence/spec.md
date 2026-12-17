# Web Persistence — Spec

This document specifies persistence and identity in the browser adapter. It
builds on [requirements.md](./requirements.md); topology and leadership are
siblings ([../02-topology/](../02-topology/spec.md),
[../03-leadership/](../03-leadership/spec.md)).

## Status

Draft.

## OPFS Databases

The leader worker owns two OPFS-backed SQLite databases
(`web-worker/leader-worker/make-leader-worker.ts:214-254`), both on the
AccessHandlePoolVFS (single connection per database):

- **State DB** — file name `state<suffix>.db` where `suffix` is the state
  schema hash (`web-worker/common/persisted-sqlite.ts:125`;
  LS.SYS.RT.WEB.PERSIST-R02). A schema change therefore opens a fresh file,
  which is what makes the leader see `dbStateMissing` and rebuild. See the
  trigger chain specified in
  `../../../02-state/01-sqlite/02-schema-management/`.
- **Eventlog DB** — fixed file name `eventlog.db`; versioned only by
  `liveStoreStorageFormatVersion` (see the schema-management node for the
  asymmetry).

Old state-db files are archived/cleaned on leader boot
(`cleanupOldStateDbFiles`, keeping at most `MAX_ARCHIVED_STATE_DBS_IN_DEV
= 3` in dev) to avoid exhausting the OPFS access-handle pool.

## Storage Probes and Fallback

Two independent OPFS probes run (`checkOpfsAvailability`): the client
session probes before deciding the app-visible
`storageMode`; the leader worker probes to decide actual DB backing and, on
failure, creates in-memory databases plus a `bootStatus` warning with a
`BootWarningReason` (`private-browsing` on `SecurityError`/
`NotAllowedError`, else `storage-unavailable`). The dual-probe divergence
risk is contracted at the parent level (`LS.SYS.RT-R16`,
[../../.delta/DELTA-002-dual-storage-probes.md](../../.delta/DELTA-002-dual-storage-probes.md)).

## Leader snapshot admission

The elected leader checks the stock rebuild marker and full event sequence,
then validates retained rows and rollback records against in-memory replay.
A raw OPFS copy cannot prove who owns it. The session imports a snapshot
from the live leader with the pull queue already attached. Its admission
expires with that owner and never enters either database.

An application with an external allocation catalog must supply the opening
mode under writer ownership. Creation is single use. Existing storage must
contain the expected eventlog. Supported restore operations allocate a fresh
namespace and switch only after quiescing old owners. Stock bytes cannot
authenticate an out-of-band substitution of a coherent database pair.

## Identity Keys

Both persisted variants derive identity via `getPersistedId`
(`persisted-adapter.ts:593-620`; LS.SYS.RT.WEB.PERSIST-R04):

- `clientId` — `localStorage` key `livestore:clientId:<storeId>`, shared by
  all tabs of the origin, created once as `nanoid(5)`.
- `sessionId` — `sessionStorage` key `livestore:sessionId:<storeId>`, per
  tab; survives reloads and same-tab restores; a new tab gets a fresh id.
  Browser tab duplication copies `sessionStorage`, so a duplicated tab
  inherits the same `sessionId` (platform behavior, not guarded).
- Non-window contexts fall back to a fresh random id per boot.

`resetPersistence` deletes the persisted databases and broadcasts an
intentional shutdown (`adapter-reset`) first
(LS.SYS.RT.WEB.PERSIST-R03); it is skipped with a warning when storage is
unavailable (`persisted-adapter.ts:221-230`).
