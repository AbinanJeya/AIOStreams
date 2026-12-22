"""Fork only: IMDb's rating of each episode of a show, from IMDb's daily data files.

GET /jellyfin/imdb-ratings/<configuration>/<tt id>, with the Authorization header the app sends
its server. Only someone signed in to that configuration gets an answer: IMDb gives the files
for personal use, not for publishing again.
"""
import gzip
import hashlib
import json
import os
import re
import sqlite3
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

DATA = os.environ.get('DATA_DIR', '/data')
UPSTREAM = os.environ.get('JELLYFIN_URL', 'http://aiometadata:3232/jellyfin').rstrip('/')
FILES = os.environ.get('IMDB_FILES', 'https://datasets.imdbws.com').rstrip('/')
PORT = int(os.environ.get('PORT', '8080'))
DB = os.path.join(DATA, 'episodes.db')
# What an earlier version kept, without the years.
OLD_DB = os.path.join(DATA, 'ratings.db')
CHECK_EVERY = 6 * 3600
RETRY_AFTER = 15 * 60
SIGNED_IN_FOR = 10 * 60
MAX_KNOWN = 1000

ROUTE = re.compile(r'^/jellyfin/imdb-ratings/([0-9a-fA-F-]{36})/tt(\d{5,10})$')
known = {}
lock = threading.Lock()


def log(message):
    print(time.strftime('%Y-%m-%d %H:%M:%S'), message, flush=True)


def fetch(name, target):
    with urllib.request.urlopen(f'{FILES}/{name}', timeout=60) as res, open(target, 'wb') as out:
        while chunk := res.read(1 << 20):
            out.write(chunk)


def published():
    request = urllib.request.Request(f'{FILES}/title.ratings.tsv.gz', method='HEAD')
    with urllib.request.urlopen(request, timeout=30) as res:
        return res.headers.get('Last-Modified') or time.strftime('%Y-%m-%d')


def current():
    try:
        with sqlite3.connect(f'file:{DB}?mode=ro', uri=True) as db:
            return db.execute('SELECT published FROM about').fetchone()[0]
    except (sqlite3.Error, TypeError):
        return None


def build(stamp):
    started = time.time()
    ratings_file, episodes_file, titles_file, fresh = (
        os.path.join(DATA, n) for n in ('ratings.gz', 'episodes.gz', 'titles.gz', 'episodes.new')
    )
    try:
        fetch('title.ratings.tsv.gz', ratings_file)
        fetch('title.episode.tsv.gz', episodes_file)
        fetch('title.basics.tsv.gz', titles_file)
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
    finally:
        for file in (ratings_file, episodes_file, titles_file, fresh):
            if os.path.exists(file):
                os.remove(file)


def keep_fresh():
    while True:
        wait = CHECK_EVERY
        try:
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
