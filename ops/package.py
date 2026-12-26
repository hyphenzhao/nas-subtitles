"""Make a portable, secret-free unpacked extension, without bundling deployment files."""
from pathlib import Path
import json
import ipaddress
import os
import zipfile
import hashlib
import re
root = Path(__file__).resolve().parents[1]
ext = root/'extension'
host = ipaddress.IPv4Address(os.environ.get('SHENGYI_HOST', '127.0.0.1'))
if not (host.is_loopback or any(host in ipaddress.ip_network(net) for net in
        ('10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'))):
    raise ValueError('SHENGYI_HOST must be a private IPv4 address')
endpoint = f'ws://{host}:8421/v1/live'.encode()
def packaged(file):
    data = file.read_bytes()
    if file.name == 'README.md':
        # The portable guide ends before the source-tree links and screenshots.
        data = data.partition(b'<!-- repository-only -->')[0].rstrip() + b'\n'
    if file.name in ('config.js', 'README.md'):
        data = data.replace(b'ws://127.0.0.1:8421/v1/live', endpoint)
    return data
manifest=json.loads((ext/'manifest.json').read_text())
version=manifest['version']
files=[file for file in ext.rglob('*') if file.is_file() and file.suffix in ('.js','.css','.svg','.png','.html','.json')]
assert all(not f.is_symlink() for f in files)
dest=root/'dist'/f'ShengYi-Chrome-Edge-{version}.zip'
dest.parent.mkdir(exist_ok=True)
with zipfile.ZipFile(dest,'w',zipfile.ZIP_DEFLATED) as z:
    for file in sorted(files): z.writestr(file.relative_to(root).as_posix(), packaged(file))
    z.writestr('安装说明.txt',b'\xef\xbb\xbf'+packaged(root/'README.md').replace(b'\n',b'\r\n'))
with zipfile.ZipFile(dest) as z:
    assert z.testzip() is None
    assert 'extension/manifest.json' in z.namelist()
    assert not any('pairing.txt' in f or '.private' in f or f.startswith('/') or '..' in f for f in z.namelist())
    config=z.read('extension/config.js')
    assert endpoint in config and b"token: ''" in config
    for name in z.namelist():
        if not name.endswith('.png'):
            assert not re.search(rb'(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])',z.read(name)),name
    for item in [*manifest['icons'].values(),manifest['background']['service_worker'],manifest['action']['default_popup']]:
        assert 'extension/'+item in z.namelist()
    print(dest,len(z.namelist()),dest.stat().st_size,hashlib.sha256(dest.read_bytes()).hexdigest())
