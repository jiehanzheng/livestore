# Verify LiveStore 397e4b21

This recipe is for the local SDK candidate. It does not publish or attest a release. Two Git bundles suffice for source and verification. No prior working tree, Genie, global Bun or pnpm, simulator, browser or app checkout is required.

## Prerequisites

Use a fresh, writable development scratch directory outside a Git or JS workspace, with at least 4 GiB spare for a warm package store. Allow additional space for a cold cache. The verified host was macOS arm64 with Git 2.54.0, Python 3.15.2 (tarfile extraction filters required), bootstrap Node 26.13.1 and npm 11.20.0, a POSIX shell, tar and shasum. Use a normal case-preserving filesystem with symlink support. The recipe uses npm registry access and the pnpm content store. It is not an offline package mirror. npm must permit the pinned node, bun and pnpm installer scripts and platform-specific optional binaries. npm 11 reported install-script warnings but ran these installers. No global configuration changes are necessary.

Place sdk-inputs.bundle and sdk-verifier.bundle together in a directory and run these commands from there after verifying their SHA-256 checksums against the separate handoff. The inputs bundle contains full history for both required tips. Keep it local.

```sh
set -eu
inputs=$PWD
work=$(mktemp -d /private/tmp/livestore-397e4b21.XXXXXXXX)
mkdir "$work/temp_nocommit"
printf '*\n' > "$work/temp_nocommit/.gitignore"
cd "$work/temp_nocommit"
git clone --branch verify-sdk "$inputs/sdk-verifier.bundle" verifier
git -C verifier archive HEAD > recipe.tar
tar -xf recipe.tar
sh verify.sh "$inputs/sdk-inputs.bundle" > verification.log 2>&1
printf 'Verified SDK at %s/verified/stable-sdk\n' "$PWD"
```

Use a new work directory for every build. If the command fails, inspect verification.log. The inventory is written before the boundary and runtime checks, so require a successful exit from the entire script. The source must remain clean, including ignored files. The separate temporary Git snapshot has local placeholder author metadata. No global Git identity is required.

## Inputs and outputs

- SDK source 397e4b210e1870d6a6ba190511d609d915c514b2 descends from 2732e8a36a1e571fd47b88374331a03db9174005. The pinned non-ancestor 3f34c39a141740b982592164f55e7a712da56319 provides adapter implementations, regression tests, pack selection and the writer. A single-branch SDK checkout alone is insufficient.
- The two committed npm locks bootstrap Node 24.22.3, Bun 1.3.13, pnpm 12.15.0 for the stable build and pnpm 12.16.0 for the isolated adapters and export. The PNPM_STOCK and PNPM_PLATFORM variables must point to absolute executable paths in distinct bin directories. build.py prepends their parent directories to PATH. Both workspaces install with frozen lockfiles and compile with TypeScript 7.0.2.
- The SDK build invokes its committed boundary.mjs and 116 Vitest cases across the two source commits. Expect 204 checked modules, four allowed adapter callers, then 18 recovery and replay, 46 store, 46 Node and six Expo tests. The seven additional packaging controls live in this verifier, separately from the SDK SHA. They verify all file bytes, modes, package hashes, inventory, source seal, fresh output, refusal to replace output, stale metadata and HEAD, cleanup and invalid paths.
- The 12 packages under verified/stable-sdk/packages contain 2,267 files. Inventory SHA-256 must equal 4fde840f201db2e97257d1cf33adaf0efeb6350af414e3d82417cbb687d69ea3. Directory identity is b3518ea18db56da4cc2a973c88b553b788a67c10a715d14ca5aa3d045953591d. Source seal is abcb795576eacbb42728dc4c91f1e6026044ca08bd2b854aa5d3e32562333e48.

## Release boundary

This independently pins the output of the isolated packer. It does not create a reviewed producer or release receipt. The shared-worker mixed-build gate and app production acceptance are owned by the main chat. The maintained demos and docs are a separate dependency cohort. Their journeys are not covered by these 116 tests.

For a generator-independent release, review and approve this separate recipe and its two source pins as the supported producer. Bind the trusted recipe, tools, locks, source revisions, consumer graph, successful test evidence and exact payload to an independently verified receipt. Verify in a second clean checkout, prevent promotion on any failed check and retain the existing API, integrity, recovery and consumer checks. Archive the required non-ancestor or pin it under an enduring ref. Keep the legacy staging pipeline separate. Its 15 descriptor-dependent tests exercise a different reviewed patch and receipt path. They cannot be counted as passing or replaced by a fabricated tools.json.

Resolve the remaining test-policy differences explicitly. Stock fingerprint pins conflict with the fork's retained state contract. Eleven telemetry snapshots differ in span ordering. Keep the prior reviewed fingerprint coverage and validate order-insensitive trace content where concurrency permits it. The stock expectations remain in the immutable SDK source. Any change to that source requires a new seal and fresh review. The current SDK also has a trailing blank line in scripts/maintained-sdk/platform/pnpm-workspace.yaml reported by git diff --check. No publication is authorized.
