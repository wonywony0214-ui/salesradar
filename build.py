"""Bundle the browser-local dashboard and copy its lossless data packages.

The original CSV files are only needed when running prepare_data.py.
The normal build uses the committed packages in src/data.
"""
from pathlib import Path
import base64
import json
import shutil
import zipfile

root = Path(__file__).resolve().parent
manifest = json.loads((root / 'src/datasets.json').read_text(encoding='utf-8'))
html = (root / 'src/template.html').read_text(encoding='utf-8')
for marker, filename in [
    ('/*APP_CSS*/', 'styles.css'),
    ('/*APP_ENGINE*/', 'engine.js'),
    ('/*APP_API_IMPORT*/', 'api-import.js'),
    ('/*APP_WORKER*/', 'worker.js'),
    ('/*APP_SLICERS*/', 'slicers.js'),
    ('/*APP_JS*/', 'app.js'),
]:
    html = html.replace(marker, (root / 'src' / filename).read_text(encoding='utf-8'))

def bundle(config):
    payload = json.dumps(config, ensure_ascii=False, separators=(',', ':')).replace('<', '\\u003c')
    return html.replace('/*APP_DATA*/', payload)

(root / 'dist/data').mkdir(parents=True, exist_ok=True)
for dataset in manifest['datasets']:
    source = root / 'src' / dataset['path']
    destination = root / 'dist' / dataset['path']
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, destination)
(root / 'dist/index.html').write_text(bundle(manifest), encoding='utf-8')

default = next(d for d in manifest['datasets'] if d['id'] == manifest['defaultId'])
offline = {
    'defaultId': default['id'],
    'datasets': [default],
    'embeddedPacked': base64.b64encode((root / 'src' / default['path']).read_bytes()).decode('ascii'),
}
(root / 'exports').mkdir(exist_ok=True)
standalone = root / 'exports/procurement_radar_all_items.html'
standalone.write_text(bundle(offline), encoding='utf-8')
starter = root / 'exports/procurement_api_starter.zip'
with zipfile.ZipFile(starter, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
    for name in ['procurement_api_collector.py', 'start_windows.bat', 'README_KO.txt']:
        archive.write(root / 'integration' / name, name)
(root / 'dist/downloads').mkdir(exist_ok=True)
shutil.copyfile(starter, root / 'dist/downloads' / starter.name)
print(json.dumps({
    'site': str(root / 'dist/index.html'),
    'siteHtmlBytes': (root / 'dist/index.html').stat().st_size,
    'dataPackages': len(manifest['datasets']),
    'standalone': str(standalone),
    'standaloneBytes': standalone.stat().st_size,
    'apiStarter': str(starter),
}, ensure_ascii=False))
