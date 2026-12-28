"""Fork only: IMDb's rating of each episode of a show, from IMDb's data files.

GET /jellyfin/imdb-ratings/<configuration>/<tt id>, with the Authorization header the app sends
its server. Only someone signed in to that configuration gets an answer: IMDb gives the files
for personal use, not for publishing again.
"""
import gzip
import hashlib
import http.client
import json
import os
import re
import socket
import sqlite3
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from email.utils import formatdate, parsedate_to_datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

DATA = os.environ.get('DATA_DIR', '/data')
UPSTREAM = os.environ.get('JELLYFIN_URL', 'http://aiometadata:3232/jellyfin').rstrip('/')
FILES = os.environ.get('IMDB_FILES', 'https://datasets.imdbws.com').rstrip('/')
PORT = int(os.environ.get('PORT', '8080'))
DB = os.path.join(DATA, 'episodes.db')
# What an earlier version kept, without the years.
OLD_DB = os.path.join(DATA, 'ratings.db')
# Each is replaced about twice a day, at a time of its own.
NAMES = ('ratings', 'episode', 'basics')
CHECK_EVERY = 30 * 60
# IMDb's files come from a network whose every location keeps its copy for a day, so the newest
# is at some long before the nearest. One home network in each region, for a DNS server to name
# the location near it.
REGIONS = (
    '81.128.0.0', '84.128.0.0', '90.0.0.0', '91.152.0.0', '126.0.0.0', '116.86.0.0',
    '49.32.0.0', '1.128.0.0', '177.32.0.0', '76.80.0.0', '70.112.0.0', '71.163.0.0',
    '99.224.0.0', '24.16.0.0', '105.224.0.0', '121.128.0.0',
)
LOOKUP = 'https://dns.google/resolve?type=A&name={}&edns_client_subnet={}/24'
RETRY_AFTER = 15 * 60
SIGNED_IN_FOR = 10 * 60
MAX_KNOWN = 1000

ROUTE = re.compile(r'^/jellyfin/imdb-ratings/([0-9a-fA-F-]{36})/tt(\d{5,10})$')
known = {}
lock = threading.Lock()


def log(message):
    print(time.strftime('%Y-%m-%d %H:%M:%S'), message, flush=True)


def kept(name):
    return os.path.join(DATA, f'title.{name}.tsv.gz')


def opener(address):
    """Asks the location at an address, which still has to prove it is IMDb's. None is any."""
    if not address:
        return urllib.request.build_opener()

    class Connection(http.client.HTTPSConnection):
        def connect(self):
            sock = socket.create_connection((address, 443), self.timeout)
            self.sock = self._context.wrap_socket(sock, server_hostname=self.host)

    class Handler(urllib.request.HTTPSHandler):
        def https_open(self, request):
            return self.do_open(Connection, request)

    return urllib.request.build_opener(Handler)


def located(region):
    """The address IMDb's files have there, or None."""
    host = urllib.parse.urlsplit(FILES).hostname
    try:
        with urllib.request.urlopen(LOOKUP.format(host, region), timeout=10) as res:
            return next(a['data'] for a in json.load(res)['Answer'] if a['type'] == 1)
    except (OSError, ValueError, KeyError, StopIteration):
        return None


def dated(address):
    """When the ratings at a location are from, 0 if it can't be asked."""
    request = urllib.request.Request(f'{FILES}/title.ratings.tsv.gz', method='HEAD')
    try:
        with opener(address).open(request, timeout=10) as res:
            return parsedate_to_datetime(res.headers['Last-Modified']).timestamp()
    except (OSError, ValueError, TypeError, http.client.HTTPException):
        return 0


def newest():
    """When the newest ratings anywhere are from, and the locations that said they have them."""
    with ThreadPoolExecutor(8) as pool:
        places = [None, *sorted(set(filter(None, pool.map(located, REGIONS))))]
        dates = list(pool.map(dated, places))
    return max(dates), [place for place, date in zip(places, dates) if date == max(dates)]


def fetch_ratings():
    date, places = newest()
    if os.path.exists(kept('ratings')) and os.path.getmtime(kept('ratings')) >= date > 0:
        return
    # A location is many machines, and the next to answer may have an older copy.
    if not any(fetch('ratings', place, date - 1) for place in places):
        fetch('ratings')


def fetch(name, address=None, after=0):
    """Downloads a file where IMDb's is newer than the one kept, which has IMDb's date, and than
    `after`. Whether it did."""
    request = urllib.request.Request(f'{FILES}/title.{name}.tsv.gz')
    if os.path.exists(kept(name)):
        after = max(after, os.path.getmtime(kept(name)))
    if after > 0:
        request.add_header('If-Modified-Since', formatdate(after, usegmt=True))
    part = kept(name) + '.part'
    try:
        with opener(address).open(request, timeout=60) as res, open(part, 'wb') as out:
            while chunk := res.read(1 << 20):
                out.write(chunk)
            size, date = res.headers.get('Content-Length'), res.headers.get('Last-Modified')
        if size and os.path.getsize(part) != int(size):
            raise ValueError(f'{name} was cut short')
        if date:
            at = parsedate_to_datetime(date).timestamp()
            os.utime(part, (at, at))
        os.replace(part, kept(name))
        return True
    except urllib.error.HTTPError as error:
        if error.code != 304:
            raise
        return False
    finally:
        if os.path.exists(part):
            os.remove(part)


def published():
    """The dates of the files kept, the ratings' first."""
    return ', '.join(
        time.strftime('%Y-%m-%d %H:%M:%S', time.gmtime(os.path.getmtime(kept(n)))) for n in NAMES
    )


def current():
    try:
        with closing(sqlite3.connect(f'file:{DB}?mode=ro', uri=True)) as db:
            return db.execute('SELECT published FROM about').fetchone()[0]
    except (sqlite3.Error, TypeError):
        return None


def build(stamp):
    started = time.time()
    ratings_file, episodes_file, titles_file = map(kept, NAMES)
    fresh = os.path.join(DATA, 'episodes.new')
    try:
        # A byte per title id, its rating times ten: far smaller than a dictionary.
        ratings = bytearray(1 << 26)
        with gzip.open(ratings_file, 'rt', encoding='utf-8') as lines:
            next(lines)
            for line in lines:
                title, rating, _ = line.split('\t')
                at = int(title[2:])
                if at >= len(ratings):
                    ratings.extend(bytes(at - len(ratings) + (1 << 20)))
                ratings[at] = round(float(rating) * 10)

        # The year each came out, counted from 1900 to fit a byte. 0 where it isn't known.
        years = bytearray(len(ratings))
        with gzip.open(titles_file, 'rb') as lines:
            next(lines)
            for line in lines:
                title, kind, _, _, _, year, _ = line.split(b'\t', 6)
                if kind == b'tvEpisode' and year.isdigit() and 1900 < int(year) < 2156:
                    at = int(title[2:])
                    if at < len(years):
                        years[at] = int(year) - 1900

        def rated():
            with gzip.open(episodes_file, 'rt', encoding='utf-8') as lines:
                next(lines)
                for line in lines:
                    title, show, season, episode = line.rstrip('\n').split('\t')
                    at = int(title[2:])
                    if at < len(ratings) and ratings[at] and season != '\\N' and episode != '\\N':
                        year = years[at] and years[at] + 1900
                        yield int(show[2:]), int(season), int(episode), ratings[at], year

        if os.path.exists(fresh):
            os.remove(fresh)
        db = sqlite3.connect(fresh)
        db.execute('PRAGMA journal_mode=OFF')
        db.execute(
            'CREATE TABLE episodes (show INT, season INT, episode INT, rating INT, year INT,'
            ' PRIMARY KEY (show, season, episode)) WITHOUT ROWID'
        )
        db.execute('CREATE TABLE about (published TEXT)')
        db.executemany('INSERT OR REPLACE INTO episodes VALUES (?, ?, ?, ?, ?)', rated())
        count = db.execute('SELECT count(*) FROM episodes').fetchone()[0]
        # A file cut short or changed in shape shouldn't replace a good copy.
        if count < 100_000:
            raise ValueError(f'only {count} episodes')
        db.execute('INSERT INTO about VALUES (?)', (stamp,))
        db.commit()
        db.close()
        os.replace(fresh, DB)
        if os.path.exists(OLD_DB):
            os.remove(OLD_DB)
        log(f'{count} episodes from {stamp}, in {time.time() - started:.0f} s')
    except Exception:
        # Whichever is at fault is downloaded again.
        for file in (ratings_file, episodes_file, titles_file):
            os.remove(file)
        raise
    finally:
        if os.path.exists(fresh):
            os.remove(fresh)


def keep_fresh():
    while True:
        wait = CHECK_EVERY
        try:
            # Only the ratings are worth the search: episodes are listed weeks before they air.
            fetch_ratings()
            fetch('episode')
            fetch('basics')
            stamp = published()
            if stamp != current():
                build(stamp)
        except Exception as error:  # the copy there is keeps answering
            log(f'update failed: {error!r}')
            wait = RETRY_AFTER
        time.sleep(wait)


def signed_in(configuration, authorization):
    """True or False, or None where the server can't be asked."""
    if not authorization or len(authorization) > 2000:
        return False
    # The token itself is never kept.
    who = hashlib.sha256(f'{configuration} {authorization}'.encode()).digest()
    with lock:
        if known.get(who, 0) > time.time():
            return True
    request = urllib.request.Request(
        f'{UPSTREAM}/{configuration}/Users/Me', headers={'Authorization': authorization}
    )
    try:
        with urllib.request.urlopen(request, timeout=10) as res:
            if not json.load(res).get('Id'):
                return False
    except urllib.error.HTTPError as error:
        return False if error.code in (400, 401, 403, 404) else None
    except (OSError, ValueError, AttributeError):
        return None
    with lock:
        if len(known) >= MAX_KNOWN:
            known.clear()
        known[who] = time.time() + SIGNED_IN_FOR
    return True


class Handler(BaseHTTPRequestHandler):
    timeout = 30

    def answer(self, status, body=None):
        data = b'' if body is None else json.dumps(body, separators=(',', ':')).encode()
        self.send_response(status)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Headers', 'Authorization')
        self.send_header('Access-Control-Max-Age', '86400')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):
        self.answer(204)

    def do_GET(self):
        path = self.path.split('?')[0]
        if path == '/health':
            stamp = current()
            return self.answer(200 if stamp else 503, {'published': stamp})
        match = ROUTE.match(path)
        if not match:
            return self.answer(404, {'error': 'Not found'})
        allowed = signed_in(match[1], self.headers.get('Authorization'))
        if not allowed:
            return self.answer(503 if allowed is None else 401, {'error': 'Not signed in'})
        try:
            with sqlite3.connect(f'file:{DB}?mode=ro', uri=True) as db:
                rows = db.execute(
                    'SELECT season, episode, rating, year FROM episodes WHERE show = ?',
                    (int(match[2]),),
                ).fetchall()
        except sqlite3.Error:
            return self.answer(503, {'error': 'Still loading'})
        self.answer(200, {'episodes': [[s, e, r / 10, y] for s, e, r, y in rows]})

    def log_message(self, *_):
        pass


if __name__ == '__main__':
    os.makedirs(DATA, exist_ok=True)
    threading.Thread(target=keep_fresh, daemon=True).start()
    log(f'listening on {PORT}')
    ThreadingHTTPServer(('', PORT), Handler).serve_forever()
