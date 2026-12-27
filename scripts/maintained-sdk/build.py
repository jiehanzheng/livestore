"""Build the standalone SDK in an empty directory outside the checkout."""
from pathlib import Path
import hashlib, json, os, shutil, subprocess, sys

here = Path(__file__).resolve().parent
repo = here.parents[1]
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

def manifest(name):
    return json.loads((repo / prefix / name / 'package.json').read_text())

def copy(source, target):
    target.parent.mkdir(parents=True, exist_ok=True)
    if source.is_symlink():
        raise ValueError(source)
    if source.is_dir():
        shutil.copytree(source, target, symlinks=True, ignore=shutil.ignore_patterns('node_modules', 'temp_nocommit'))
    else:
        shutil.copy2(source, target)

def write(folder, name, metadata):
    metadata.pop('$genie', None)
    (folder / prefix / name / 'package.json').write_text(json.dumps(metadata, indent=2) + '\n')

def run(folder, *args):
    env = os.environ.copy()
    key = 'PNPM_STOCK' if folder == assembly else 'PNPM_PLATFORM'
    env['PATH'] = str(Path(env[key]).absolute().parent) + os.pathsep + env['PATH']
    subprocess.run(args, cwd=folder, env=env, check=True)

if root.is_relative_to(repo):
    raise SystemExit('Use a fresh output directory outside the source tree')
root.mkdir()
# pnpm validates all importer manifests in the frozen workspace, even for filtered installs.
for name in ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc', 'LICENSE']:
    if (repo / name).is_file():
        copy(repo / name, assembly / name)
for pattern in ['packages/*/*/package.json', 'tests/*/package.json', 'examples/*/package.json',
                'docs/package.json', 'docs/src/content/_assets/code/package.json',
                'packages/@local/astro-twoslash-code/example/package.json', 'scripts/package.json']:
    for source in repo.glob(pattern):
        relative = source.relative_to(repo)
        if relative.parent.name not in extensions:
            copy(source, assembly / relative)
for name in [*shared, 'sync-cf']:
    folder = Path(prefix) / name
    for item in ['src', 'test', 'tsconfig.json', 'vitest.config.ts', 'LICENSE', 'README.md', 'dist']:
        if item == 'dist' and name != 'wa-sqlite':
            continue
        if (repo / folder / item).exists():
            copy(repo / folder / item, assembly / folder / item)
for name, entries in extensions.items():
    m = manifest(name)
    for key, path in entries.items():
        m['exports'][key] = './src/' + path + '.ts'
        m['publishConfig']['exports'][key] = './dist/' + path + '.js'
    write(assembly, name, m)
copy(here / 'platform', platform)
for name in shared:
    for item in ['src', 'package.json', 'tsconfig.json', 'LICENSE', 'README.md', 'dist']:
        src = assembly / prefix / name / item
        dst = platform / prefix / name / item
        if src.is_file():
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
        elif src.is_dir() and (item != 'dist' or name == 'wa-sqlite'):
            shutil.copytree(src, dst)
for name in ['adapter-node', 'adapter-expo']:
    folder = Path(prefix) / name
    for item in ['src', 'package.json', 'LICENSE', 'LICENSE.upstream', 'README.md', 'tsconfig.json', 'vitest.config.ts']:
        copy(repo / folder / item, platform / folder / item)
for item in ['tests/package-common/src/retained', 'tests/package-common/vitest.config.ts']:
    copy(repo / item, assembly / item)
for tools in ['stock-tools', 'platform-tools']:
    for item in ['package.json', 'package-lock.json']:
        copy(here / tools / item, root / tools / item)
for file in ['boundary.mjs', 'export.mjs', 'build.py', 'check-export.py', 'verify.sh']:
    shutil.copy2(here / file, root / file)
# Bind the actual build inputs independent of VCS metadata, timestamps and archive paths.
digest = hashlib.sha256()
for file in sorted(root.rglob('*')):
    if file.is_symlink():
        raise ValueError(file)
    if file.is_file():
        digest.update(file.relative_to(root).as_posix().encode() + b'\0' + hashlib.sha256(file.read_bytes()).digest())
(root / 'source.sha256').write_text(digest.hexdigest() + '\n')
run(assembly, 'pnpm', '--filter', '@livestore/adapter-web...', '--filter', '@livestore/react...',
    '--filter', '@livestore/livestore...', '--filter', '@livestore/sync-cf...', 'install', '--frozen-lockfile')
run(platform, 'pnpm', 'install', '--frozen-lockfile', '--strict-peer-dependencies')
for folder, packages in [(assembly, ['livestore', 'adapter-web', 'react', 'framework-toolkit', 'sync-cf']),
                         (platform, ['adapter-node', 'adapter-expo'])]:
    run(folder, 'node', 'node_modules/typescript/bin/tsc', '--build', '--force', '--pretty', 'false',
        *[prefix + name for name in packages])
run(root, 'node', 'export.mjs')
run(root, sys.executable, 'check-export.py')
run(root, 'node', 'boundary.mjs')
run(assembly, 'pnpm', '--filter', '@local/tests-package-common...', 'install', '--frozen-lockfile')
vitest = ['node', 'node_modules/vitest/vitest.mjs', 'run']

reports = root / 'reports'
reports.mkdir()

def suite(folder, name, *args):
    run(folder, *vitest, '--reporter=default', '--reporter=json',
        '--outputFile.json=' + str(reports / (name + '.json')), *args)

suite(assembly, 'recovery', '--root', 'tests/package-common', 'persistence-recovery', 'query-dependent-replay')
for name in ['common', 'livestore', 'react', 'adapter-web', 'sqlite-wasm', 'webmesh', 'sync-cf']:
    suite(assembly, name, '--config', prefix + name + '/vitest.config.ts')
for name in ['adapter-node', 'adapter-expo']:
    suite(platform, name, '--config', prefix + name + '/vitest.config.ts')
