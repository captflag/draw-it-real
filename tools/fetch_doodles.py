"""Fetch a slice of Google's Quick, Draw! doodles (CC BY 4.0) for the classes in classes.json.

Only the first couple of megabytes of each class file are requested, not the 100 MB whole.
Usage: python fetch_doodles.py <output folder> [drawings per class]
The output folder is training data, not part of the app: keep it outside the repository.
"""
import json, os, sys, urllib.parse, urllib.request, concurrent.futures as cf

out, want = sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 2500
here = os.path.dirname(os.path.abspath(__file__))
classes = json.load(open(os.path.join(here, 'classes.json'), encoding='utf-8'))
names = list(classes['library']) + classes['other']
os.makedirs(out, exist_ok=True)

def fetch(name):
    path = os.path.join(out, name + '.json')
    if os.path.exists(path):
        return name, len(json.load(open(path))), 'cached'
    url = 'https://storage.googleapis.com/quickdraw_dataset/full/simplified/' + urllib.parse.quote(name) + '.ndjson'
    got, size = [], int(want * 700)
    for attempt in range(3):                      # ask for more if the first slice held too few recognised drawings
        req = urllib.request.Request(url, headers={'Range': f'bytes=0-{size}'})
        lines = urllib.request.urlopen(req, timeout=120).read().decode('utf-8', 'replace').split('\n')[:-1]   # last line is cut off
        got = [d['drawing'] for d in map(json.loads, lines) if d.get('recognized')]
        if len(got) >= want:
            break
        size *= 2
    json.dump(got[:want], open(path, 'w'), separators=(',', ':'))
    return name, len(got[:want]), 'fetched'

with cf.ThreadPoolExecutor(8) as ex:
    for name, n, how in ex.map(fetch, names):
        print(f'{name:16s} {n:5d} {how}', flush=True)
print('classes', len(names))
