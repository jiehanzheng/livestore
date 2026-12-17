# Build the maintained SDK

Use a clean current source archive, a POSIX shell, Python 3.10+, and npm with
registry access. The output must be a new directory outside the source.
Allow 4 GiB plus dependency caches. The tested host is macOS arm64.

```sh
sh scripts/maintained-sdk/verify.sh /absolute/new-output
```

Use `verified/stable-sdk` only after the command succeeds. Keep the inventory,
`verified/source.sha256` and the nine JSON files in `verified/reports` with
the consumer test results. The source digest covers the staged build inputs.
The package identity covers selected paths, permissions and file contents.
The receipt is unsigned. Compare it against an independently trusted build.

The bootstrap installs Node 24.22.3, Bun 1.3.13 and pnpm 12.15.0 for the
stock workspace and pnpm 12.16.0 for the isolated platform workspace.
Both installs use frozen lockfiles. No Git metadata, earlier revision,
global package-manager installation or generated manifest edit is needed.
The shared package manifests derive from upstream. The staging step adds
only the common SOURCE and maintenance paths and SQLite browser maintenance
paths. The two internal subpaths are technically importable. The boundary
check restricts runtime callers and checks public barrels.

## Maintenance and removal criteria

* Keep the stock format, schema hashes, marker and physical file order.
  Two commits can leave a completed projection ahead of the eventlog.
  Compare the full head, then replay into isolated memory and compare
  application rows and pending rollback records. A matching projection is
  opened without durable writes. This costs a full replay on retained
  opens. Migration hooks must tolerate an isolated validation attempt.
  Remove this check when upstream detects interrupted commits, same-head
  confirmation changes and materializer changes without additional bytes.
* An external catalog grants a single creation attempt to an elected writer.
  Existing opens must refuse missing storage. Restore only into a different
  installation while prior writers are excluded. Coherent out-of-band file
  substitution cannot be authenticated by the data itself.
* Keep the leader queue and per-write outcomes until upstream can fence
  stale workers and distinguish rejection from ambiguous persistence through
  shutdown. Client provenance belongs to a live session only.
* The Node and Expo adapters own exclusive creation and teardown and share
  the SDK maintenance reader. Replace them once stock provides those
  boundaries. Expo also requires SQLite image import and native resource
  accounting. Application code should not own internal allocation permits.
* Capture and adoption use v2 contracts. Use `inspectLegacySourceCapture`
  for offline v1 receipt and row inspection. Old intents cannot authorize
  changes. Adoption validates a fresh backend and complete pre/post digests
  under exclusive ownership.

The retained recovery tests use a controlled clock and stock 2732e8a36
file hashes for direct reconstruction, pending events and rebases. Regenerate
the hashes only from independent matching stock runs. Compare all files,
including journals, after closing both handles. Browser and native app
acceptance still require platform-specific tests.
