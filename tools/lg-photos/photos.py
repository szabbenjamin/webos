"""Private, read-only WebDAV photo feed for the LG webOS 4 Python runtime."""
from __future__ import print_function
import base64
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
    result = set()
    if b'<!' in xml:
        raise ValueError('unsupported XML declaration')
    for href in ET.fromstring(xml).findall('{DAV:}response/{DAV:}href'):
        if not href.text:
            continue
        target = urlsplit(urljoin(base, href.text))
        path = unquote(target.path)
        if (target[:2] != root[:2] or target.query or target.fragment or
                not path.startswith(folder)):
            continue
        name = path[len(folder):]
        if '/' not in name and '\\' not in name and name.lower().endswith(('.jpg', '.jpeg', '.png')):
            result.add(base + quote(name, safe=''))
    return sorted(result)


def feed(config, destination, once=False):
    base = config['url'].rstrip('/') + '/'
    root = urlsplit(base)
    if root.scheme != 'https' or not root.hostname or root.username or root.query or root.fragment:
        raise ValueError('expected HTTPS folder')
    auth = (config['username'] + ':' + config['password']).encode('utf-8')
    opener = build_opener(NoRedirect)

    def fetch(url, listing=False):
        req = Request(url)
        req.add_header('Authorization', 'Basic ' + base64.b64encode(auth).decode('ascii'))
        if listing:
            req.get_method = lambda: 'PROPFIND'
            req.add_header('Depth', '1')
        limit = (4 if listing else 16) * 1024 * 1024
        response = opener.open(req, timeout=12)
        try:
            data = response.read(limit + 1)
            if len(data) > limit:
                raise ValueError('response too large')
            return data
        finally:
            response.close()

    images = children(base, fetch(base, True))
    print('Photos available:', len(images))
    if not images:
        return
    while True:
        random.shuffle(images)
        for url in images:
            try:
                data = fetch(url)
                if not data.startswith((b'\xff\xd8\xff', b'\x89PNG\r\n\x1a\n')):
                    raise ValueError('not an image')
                with open(destination + '.part', 'wb') as output:
                    output.write(data)
                os.rename(destination + '.part', destination)
                if once:
                    return
                time.sleep(15)
            except Exception as error:
                print('Photo skipped:', type(error).__name__)
                time.sleep(3)


if __name__ == '__main__':
    import sys
    os.umask(0o077)
    try:
        with open('source.json') as source:
            feed(json.load(source), sys.argv[1], '--once' in sys.argv)
    except Exception as error:
        print('Feed unavailable:', type(error).__name__, getattr(error, 'code', ''))
        sys.exit(1)
