"""Recompute the entire consumer-visible file inventory independently of pnpm pack."""
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory

def digest(data):
    return hashlib.sha256(data).hexdigest()

def commitment(value):
    return digest(json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode())

def inventory(root):
    if set(p.name for p in root.iterdir()) != {'candidate-artifact-inventory.json', 'packages'}:
        raise ValueError('Unexpected top-level export entry')
    if any(path.is_symlink() for path in root.rglob('*')):
        raise ValueError('Export contains a symbolic link')
    if [p.name for p in (root / 'packages').iterdir()] != ['@livestore']:
        raise ValueError('Unexpected package scope')
    packages = []
    for folder in sorted((root / 'packages/@livestore').iterdir()):
        files = []
        for path in sorted(folder.rglob('*'), key=lambda p: p.as_posix()):
            if path.is_dir():
                continue
            data = path.read_bytes()
            files.append(dict(path=path.relative_to(folder).as_posix(), mode=path.stat().st_mode & 0o777,
                              bytes=len(data), sha256=digest(data)))
        packages.append(dict(name='@livestore/' + folder.name, sha256=commitment(files), files=files))
    return packages

def verify(root):
    receipt = json.loads((root / 'candidate-artifact-inventory.json').read_bytes())
    packages = inventory(root)
    if len(packages) != 12 or packages != sorted(receipt['packages'], key=lambda pkg: pkg['name']):
        raise ValueError('Package files or modes differ from the receipt')
    identity = commitment([dict(name=p['name'], sha256=p['sha256']) for p in receipt['packages']])
    source = Path('source.sha256').read_text().strip()
    if (receipt['contract'] != 'livestore-qualified-package-payload-v1'
            or sum(len(p['files']) for p in packages) != receipt['files']
            or receipt['directoryIdentity'] != identity
            or receipt['sourceSeal'] != commitment([identity, source])):
        raise ValueError('Invalid export commitment')
    print('Checked', receipt['files'], 'files in', len(packages), 'packages')

def negative_controls():
    # A tiny independent fixture exercises the same verifier without touching the real export.
    with TemporaryDirectory(dir='.') as folder:
        root = Path(folder)
        manifest = root / 'candidate-artifact-inventory.json'
        manifest.touch()
        scope = root / 'packages/@livestore'
        for index in range(12):
            package = scope / str(index)
            package.mkdir(parents=True)
            (package / 'index.js').write_text('export {}')
        packages = inventory(root)
        identity = commitment([dict(name=p['name'], sha256=p['sha256']) for p in packages])
        source = Path('source.sha256').read_text().strip()
        receipt = dict(contract='livestore-qualified-package-payload-v1', files=12, packages=packages,
                       directoryIdentity=identity, sourceSeal=commitment([identity, source]))
        manifest.write_text(json.dumps(receipt))
        verify(root)
        def refuse(label):
            try:
                verify(root)
            except ValueError:
                return
            raise RuntimeError('Accepted invalid ' + label)
        for field in ('sourceSeal', 'directoryIdentity', 'files'):
            manifest.write_text(json.dumps({**receipt, field: None}))
            refuse(field)
        manifest.write_text(json.dumps(receipt))
        target = scope / '0/index.js'
        mode = target.stat().st_mode
        target.chmod(mode ^ 0o100)
        refuse('permissions')
        target.chmod(mode)
        target.write_text('export []')
        refuse('contents')
        target.unlink()
        refuse('missing file')
        target.symlink_to('../1/index.js')
        refuse('symlink')
        print('Seven negative controls passed')

if __name__ == '__main__':
    verify(Path('stable-sdk'))
    negative_controls()
