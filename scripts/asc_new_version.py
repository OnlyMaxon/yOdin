#!/usr/bin/env python3
"""Create the App Store Connect version record for the version in app.json.

    python scripts/asc_new_version.py            # show what it would do
    python scripts/asc_new_version.py --create   # actually create it

Why this exists as its own script: `asc_fill.py` fills a version record, it does
not create one -- it PATCHes the *newest* record's versionString to whatever
app.json says. Run with no editable record present and that points at a released
version, which is the wrong operation on the one object you must not touch.

The missing-record case is not rare, it is every release: a build uploads to
TestFlight happily with no version record at all, and the gap only shows up when
you go to submit and the build picker is empty. The matching trap on the other
side cost build 9 -- a build whose `version` is already READY_FOR_SALE is
refused at intake (ITMS-90186 / ITMS-90062) and creates no record whatsoever, so
it looks like it simply vanished. Both checks below exist for those two.
"""
import os, sys, json, urllib.request, urllib.error

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from asc import env, token, get, API, ROOT

# Matches the previous versions: the developer presses the button, Apple does not
# release on approval by itself.
RELEASE_TYPE = 'AFTER_APPROVAL'


def post(path, body, tok):
    req = urllib.request.Request(
        API + path,
        data=json.dumps(body).encode(),
        headers={'Authorization': f'Bearer {tok}', 'Content-Type': 'application/json'},
        method='POST',
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, json.loads(r.read() or b'{}')
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read() or b'{}')
        except Exception:
            return e.code, {}


def main():
    create = '--create' in sys.argv
    cfg = env()
    tok = token(cfg)
    app_id = cfg['ASC_APP_ID']

    want = json.load(open(os.path.join(ROOT, 'app.json'), encoding='utf-8'))['expo']['version']
    print(f'app.json version: {want}')

    versions = get(f'/v1/apps/{app_id}/appStoreVersions?limit=20', cfg, tok)['data']
    print('existing records:')
    for v in versions:
        a = v['attributes']
        print(f"  {a['versionString']:<8} {a['appStoreState']:<22} {a.get('platform')}")

    same = [v for v in versions if v['attributes']['versionString'] == want]
    if same:
        state = same[0]['attributes']['appStoreState']
        print(f'\nA record for {want} already exists ({state}). Nothing to create.')
        if state == 'READY_FOR_SALE':
            print('That version has shipped: a build carrying it will be refused at intake.')
            print('Bump `version` in app.json before building.')
        return 0

    print(f'\nWould create: versionString={want} platform=IOS releaseType={RELEASE_TYPE}')
    if not create:
        print('Dry run. Re-run with --create to write it.')
        return 0

    status, body = post('/v1/appStoreVersions', {
        'data': {
            'type': 'appStoreVersions',
            'attributes': {'platform': 'IOS', 'versionString': want, 'releaseType': RELEASE_TYPE},
            'relationships': {'app': {'data': {'type': 'apps', 'id': app_id}}},
        },
    }, tok)

    if status not in (200, 201):
        print(f'FAILED  HTTP {status}')
        for err in body.get('errors', [{}]):
            print('  ', err.get('title'), '-', err.get('detail'))
        return 1

    vid = body['data']['id']
    print(f'created  id={vid}  state={body["data"]["attributes"]["appStoreState"]}')
    print('\nStill to do before submitting:')
    print('  - release notes (whatsNew) on the version localization')
    print('  - attach a build: it must be newer than everything this release changed')
    print('  - screenshots carry over from the previous version; verify in the console')
    return 0


if __name__ == '__main__':
    sys.exit(main())
