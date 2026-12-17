"""Build the standalone SDK in an empty directory outside the checkout."""
from pathlib import Path
import io, json, os, shutil, subprocess, sys, tarfile

here = Path(__file__).resolve().parent
repo = here.parents[1]
retained = '3f34c39a141740b982592164f55e7a712da56319'
stable = '2732e8a36a1e571fd47b88374331a03db9174005'
root = Path(sys.argv[1]).resolve()
assembly = root / 'assembly'
platform = root / 'platform'
prefix = 'packages/@livestore/'
shared = ['common', 'utils', 'webmesh', 'common-cf', 'wa-sqlite', 'sqlite-wasm',
          'framework-toolkit', 'react', 'adapter-web', 'livestore', 'utils-dev']
extensions = {
    'common': {'./source-db': 'source-db/mod', './source-maintenance': 'source-maintenance/mod',
               './source-maintenance/internal': 'source-maintenance/internal'},
    'sqlite-wasm': {'./browser/source-maintenance': 'browser/opfs/maintenance',
                    './browser/internal-source': 'browser/opfs/source-allocation'},
}

def git(*args):
    return subprocess.check_output(['git', '-C', repo, *args])

def extract(rev, paths, dest):
    data = git('archive', rev, '--', *paths)
    with tarfile.open(fileobj=io.BytesIO(data)) as archive:
        archive.extractall(dest, filter='data')

def manifest(rev, name):
    return json.loads(git('show', rev + ':' + prefix + name + '/package.json'))

def write(folder, name, metadata):
    metadata.pop('$genie', None)
    (folder / prefix / name / 'package.json').write_text(json.dumps(metadata, indent=2) + '\n')

def run(folder, *args):
    env = os.environ.copy()
    key = 'PNPM_STOCK' if folder == assembly else 'PNPM_PLATFORM'
    env['PATH'] = str(Path(env[key]).absolute().parent) + os.pathsep + env['PATH']
    subprocess.run(args, cwd=folder, env=env, check=True)

if git('status', '--porcelain') or root.is_relative_to(repo):
    raise SystemExit('Use a clean checkout and an external fresh directory')
head = git('rev-parse', 'HEAD').decode().strip()
git('cat-file', '-e', retained + '^{commit}')
root.mkdir()
(root / 'revision').write_text(head + '\n' + retained + '\n')
# The stock lock describes other workspace importers too. Preserve their manifests
# without copying unrelated implementations into the packaging tree.
paths = git('ls-tree', '-r', '--name-only', stable).decode().splitlines()
extract(stable, [p for p in paths if p in ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc', 'LICENSE']
                 or (p.endswith('/package.json') and p.count('/') <= 5
                     and p not in [prefix + n + '/package.json' for n in extensions])], assembly)
owners = tuple(prefix + n + '/' for n in shared)
extract(head, [p for p in git('ls-tree', '-r', '--name-only', head, 'packages').decode().splitlines()
               if p.startswith(owners) and not p.endswith('/package.json')], assembly)
for name, entries in extensions.items():
    m = manifest(stable, name)
    for key, path in entries.items():
        m['exports'][key] = './src/' + path + '.ts'
        m['publishConfig']['exports'][key] = './dist/' + path + '.js'
    write(assembly, name, m)
shutil.copytree(here / 'platform', platform)
for name in shared:
    for item in ['src', 'package.json', 'tsconfig.json', 'LICENSE', 'README.md', 'dist']:
        src = assembly / prefix / name / item
        dst = platform / prefix / name / item
        if src.is_file():
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
        elif src.is_dir() and (item != 'dist' or name == 'wa-sqlite'):
            shutil.copytree(src, dst)
common = manifest(stable, 'common')
for name in ['adapter-node', 'adapter-expo']:
    extract(retained, [prefix + name + '/' + p for p in
                       ['src', 'LICENSE', 'LICENSE.upstream', 'README.md', 'tsconfig.json', 'vitest.config.ts']], platform)
    m = manifest(retained, name)
    m['version'] = common['version']
    m['devDependencies']['vitest'] = common['devDependencies']['vitest']
    write(platform, name, m)
extract(retained, ['scripts/standalone/export-sdk.ts', 'scripts/fork-qualification/qualification-recipe.mts',
                   'scripts/fork-qualification/qualification-observations.mts'], root / 'maintained')
for file in ['boundary.mjs', 'export.mjs']:
    shutil.copy2(here / file, root / file)
run(assembly, 'pnpm', '--filter', '@livestore/adapter-web...', '--filter', '@livestore/react...',
    '--filter', '@livestore/livestore...', 'install', '--frozen-lockfile')
run(platform, 'pnpm', 'install', '--frozen-lockfile', '--strict-peer-dependencies')
for folder, packages in [(assembly, ['livestore', 'adapter-web', 'react', 'framework-toolkit']),
                         (platform, ['adapter-node', 'adapter-expo'])]:
    run(folder, 'node', 'node_modules/typescript/bin/tsc', '--build', '--force', '--pretty', 'false',
        *[prefix + name for name in packages])
run(root, 'node', 'export.mjs')
run(root, 'node', 'boundary.mjs')
extract(stable, ['tests/package-common/vitest.config.ts'], assembly)
extract(retained, ['tests/package-common/src/' + p for p in [
    'leader-thread/persistence-recovery.test.ts', 'leader-thread/persistence-crash.fixture.ts',
    'client-session/query-dependent-replay.test.ts', 'test-adapter.ts'
]] + [prefix + 'livestore/src/store/store-shutdown.test.ts'], assembly)
shutil.copy2(here / 'fixture.ts', assembly / 'tests/package-common/src/leader-thread/fixture.ts')
run(assembly, 'pnpm', '--filter', '@local/tests-package-common...', 'install', '--frozen-lockfile')
vitest = ['node', 'node_modules/vitest/vitest.mjs', 'run']

# Keep verification-only sources outside package selection and TypeScript emit.
extract(retained, [prefix + 'adapter-web/src/web-worker/shared-worker/' + name + '.test.ts'
                   for name in ['leader-generations', 'leader-generations-rpc', 'write-admission',
                                'write-admission-wire']], assembly)
reports = root / 'reports'
reports.mkdir()

def suite(folder, name, *args):
    run(folder, *vitest, '--reporter=default', '--reporter=json',
        '--outputFile.json=' + str(reports / (name + '.json')), *args)

suite(assembly, 'recovery', '--root', 'tests/package-common', 'persistence-recovery', 'query-dependent-replay')
for name in ['common', 'livestore', 'react', 'adapter-web', 'sqlite-wasm', 'webmesh']:
    suite(assembly, name, '--config', prefix + name + '/vitest.config.ts')
for name in ['adapter-node', 'adapter-expo']:
    suite(platform, name, '--config', prefix + name + '/vitest.config.ts', 'source-maintenance')
