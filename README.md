# Independent SDK verification

This producer verifies a local candidate and writes a deterministic receipt. No publication, generator installation, global tool changes, browser or prior checkout are required.

## Run

Place reviewed-inputs.bundle and reviewed-verifier.bundle together. Verify their external SHA-256 pins before executing either. From that directory run the following with a fresh writable location outside any JS workspace.

```sh
set -eu
inputs=$PWD
work=$(mktemp -d /private/tmp/livestore-review.XXXXXXXX)
mkdir "$work/temp_nocommit"
printf '*\n' > "$work/temp_nocommit/.gitignore"
cd "$work/temp_nocommit"
git clone --branch verify-sdk "$inputs/reviewed-verifier.bundle" verifier
sh verifier/verify.sh "$inputs/reviewed-inputs.bundle" run > verification.log 2>&1
shasum -a 256 run/receipt.json run/verified/stable-sdk/candidate-artifact-inventory.json
printf 'Verified export at %s/run/verified/stable-sdk\n' "$PWD"
```

Use macOS arm64 with Git, Python supporting tarfile data filters, Node and npm, a POSIX shell, tar and shasum. Tested with Git 2.54.0, Python 3.15.2, bootstrap Node 26.13.1 and npm 11.20.0. Allow 4 GiB plus dependency caches, normal symlinks and hard links, npm registry access, platform binaries and installation scripts for node, bun and pnpm. Two npm ci installs bootstrap the exact versions in policy.json. SDK dependencies use separate frozen pnpm lockfiles. The package store can be reused.

The input bundle contains both SDK history and the required non-ancestor adapter, exporter and test source under sdk-retained-input. The producer checks the bundle, revisions, clean checkout, whitespace, tool versions, builds, adapter callers, public exports, runtime tests and resolved dependency graphs. Seven packaging tests cover real payload bytes and modes, path containment, symlink rejection, changed inputs, HEAD drift, repeat output and cleanup. The original SDK packer writes an inventory before testing. Only accept a successful process with the expected receipt and externally pinned inventory. Use a new output directory after any failure.

## Review and upgrades

policy.json pins the reviewed input and inventory. expected-results.json pins normalized test identities, statuses, exact skips and installed graphs. The suite totals include the original 116 focused cases. Do not add those twice. To qualify another revision, inspect the changes to source, package bytes, test results and dependencies independently before revising either pin. Run twice from clean inputs and compare receipts and exports.

The receipt binds the verifier Git revision, input revisions, tool versions, locks, inventory, source seal, package identity, tests and graphs. It is unsigned evidence for this producer. A trusted reviewer must verify the producer bundle and resulting receipt. It does not grant legacy reviewed-patch authority or attest app acceptance, demo journeys, publication or deployment. The platform workspace uses separate adapter inputs. Webmesh ownership and mixed-build acceptance remain app-level checks.
