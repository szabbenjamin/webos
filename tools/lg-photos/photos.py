"""Private, read-only WebDAV photo feed for the LG webOS 4 Python runtime."""
from __future__ import print_function
import base64
import hashlib
import json
import os
import random
import time
import xml.etree.ElementTree as ET
try:
    from urllib.request import build_opener, HTTPRedirectHandler, Request
    from urllib.parse import urlsplit, unquote, quote, urljoin
except ImportError:
    from urllib2 import build_opener, HTTPRedirectHandler, Request
    from urlparse import urlsplit, urljoin
    from urllib import unquote, quote


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def children(base, xml):
    root = urlsplit(base)
    folder = unquote(root.path)
    images, folders = set(), set()
    if b'<!' in xml:
        raise ValueError('unsupported XML declaration')
    for entry in ET.fromstring(xml).findall('{DAV:}response'):
        href = entry.find('{DAV:}href')
        if href is None or not href.text:
            continue
        value = href.text
        if not isinstance(value, str):
            value = value.encode('utf-8')
        target = urlsplit(urljoin(base, value))
        path = unquote(target.path)
        if (target[:2] != root[:2] or target.query or target.fragment or
                not path.startswith(folder)):
            continue
        name = path[len(folder):].rstrip('/')
        if name in ('', '.', '..') or '/' in name or '\\' in name or '\x00' in name:
            continue
        url = base + quote(name, safe='')
        if path.endswith('/') or entry.find('.//{DAV:}resourcetype/{DAV:}collection') is not None:
            folders.add(url + '/')
        elif name.lower().endswith(('.jpg', '.jpeg', '.png')):
            images.add(url)
    return sorted(images), sorted(folders)


def catalog(base, fetch):
    pending = [base]
    images = []
    failed = 0
    while pending:
        folder = pending.pop()
        try:
            files, folders = children(folder, fetch(folder, True))
        except Exception as error:
            if folder == base:
                raise
            failed += 1
            print('Folder skipped:', type(error).__name__)
            continue
        images.extend(files)
        pending.extend(folders)
    print('Folders skipped:', failed)
    return images


def publish(destination, sequence, data):
    # Publish the number only after the corresponding image is complete.
    path = destination + '-' + str(sequence)
    with open(path, 'wb') as output:
        output.write(data)
    with open(destination + '.part', 'w') as marker:
        marker.write(str(sequence))
    os.rename(destination + '.part', destination)


def wait_for_display(destination, sequence):
    # The renderer acknowledges a completed dissolve or a rejected image.
    # watch.py stops both processes if the handoff stalls for 75 seconds.
    while True:
        try:
            with open(destination + '.ack') as marker:
                value = marker.read(32)
        except IOError:
            value = ''
        if value in (str(sequence), '-' + str(sequence)):
            return value == str(sequence)
        time.sleep(.25)


def photo_id(url):
    return hashlib.sha256(url.encode('ascii')).hexdigest()


def feed(config, destination, once=False):
    base = config['url'].rstrip('/') + '/'
    if not isinstance(base, str):
        base = base.encode('ascii')  # Python 2 urllib expects percent-encoded bytes.
    root = urlsplit(base)
    if root.scheme != 'https' or not root.hostname or root.username or root.query or root.fragment:
        raise ValueError('expected HTTPS folder')
    auth = (config['username'] + ':' + config['password']).encode('utf-8')
    opener = build_opener(NoRedirect)

    def fetch(url, listing=False):
        body = b'<propfind xmlns="DAV:"><prop><resourcetype/></prop></propfind>'
        req = Request(url, body if listing else None)
        req.add_header('Authorization', 'Basic ' + base64.b64encode(auth).decode('ascii'))
        if listing:
            req.get_method = lambda: 'PROPFIND'
            req.add_header('Depth', '1')
            req.add_header('Content-Type', 'application/xml')
        limit = (4 if listing else 16) * 1024 * 1024
        response = opener.open(req, timeout=12)
        try:
            data = response.read(limit + 1)
            if len(data) > limit:
                raise ValueError('response too large')
            return data
        finally:
            response.close()

    files = catalog(base, fetch)
    print('Photos available:', len(files))
    sequence = 0
    displayed = None
    # Keep only URL fingerprints in RAM across watcher restarts.
    history = destination + '.seen'
    seen, rejected = set(), set()
    last = None
    if not once and os.path.exists(history):
        with open(history) as log:
            for line in log:
                if line.startswith('-'):
                    rejected.add(line[1:].strip())
                else:
                    last = line.strip()
                    seen.add(last)
    remaining, images = [], []
    for url in files:
        key = photo_id(url)
        if key in seen:
            remaining.append(url)
        elif key not in rejected or not seen:
            images.append(url)
    mode = 'a' if seen else 'w'
    while images or remaining:
        if not images:
            images, remaining = remaining, []
            mode = 'w'
        random.shuffle(images)
        # Put the last photo behind all potential alternatives, including
        # when the first few downloads turn out to be portraits.
        if last:
            images.sort(key=lambda url: photo_id(url) == last)
        for url in images:
            try:
                data = fetch(url)
                if not data.startswith((b'\xff\xd8\xff', b'\x89PNG\r\n\x1a\n')):
                    raise ValueError('not an image')
            except Exception as error:
                remaining.append(url)
                print('Photo skipped:', type(error).__name__)
                time.sleep(3)
                continue
            sequence += 1
            publish(destination, sequence, data)
            del data
            if once:
                return
            accepted = wait_for_display(destination, sequence)
            key = photo_id(url)
            with open(history, mode) as log:
                log.write(('' if accepted else '-') + key + '\n')
            mode = 'a'
            if accepted:
                remaining.append(url)
                if displayed is not None:
                    os.unlink(destination + '-' + str(displayed))
                displayed, last = sequence, key
            else:
                os.unlink(destination + '-' + str(sequence))
                print('Photo skipped: not landscape or unreadable')
        images = []


if __name__ == '__main__':
    import sys
    os.umask(0o077)
    try:
        with open('source.json') as source:
            feed(json.load(source), sys.argv[1], '--once' in sys.argv)
    except Exception as error:
        print('Feed unavailable:', type(error).__name__, getattr(error, 'code', ''))
        sys.exit(1)
