"""Fork only: IMDb's rating of each episode of a show, and a search of its films and shows, from
IMDb's data files. And a TV guide for channels without one, see guide.py.

GET /jellyfin/imdb-ratings/<configuration>/<tt id> has a show's episodes, /titles the films and
shows that fit what is asked (see `matching`), and /titles/languages the languages to ask for. POST to /guide
with `{"from", "to", "channels": [[name, group], ...]}` has those channels' programmes.
Each takes the Authorization header the app sends its server. Only someone signed in to that
configuration gets an answer: IMDb gives the files for personal use, not for publishing again.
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
from datetime import date as Date
from email.utils import formatdate, parsedate_to_datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import guide

DATA = os.environ.get('DATA_DIR', '/data')
UPSTREAM = os.environ.get('JELLYFIN_URL', 'http://aiometadata:3232/jellyfin').rstrip('/')
FILES = os.environ.get('IMDB_FILES', 'https://datasets.imdbws.com').rstrip('/')
PORT = int(os.environ.get('PORT', '8080'))
DB = os.path.join(DATA, 'imdb.db')
# What earlier versions kept, without the years, then without the films and shows.
OLD_DBS = [os.path.join(DATA, name) for name in ('ratings.db', 'episodes.db')]
# The votes each film and show had on recent days, which tell what is popular now.
VOTES_DB = os.path.join(DATA, 'votes.db')
LANGUAGES_DB = os.path.join(DATA, 'languages.db')
# Each is replaced about twice a day, at a time of its own.
NAMES = ('ratings', 'episode', 'basics')
CHECK_EVERY = 30 * 60
DAY = 24 * 3600
# A file cut short or changed in shape has fewer.
LEAST_EPISODES = int(os.environ.get('LEAST_EPISODES', '100000'))
LEAST_TITLES = int(os.environ.get('LEAST_TITLES', '50000'))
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

KINDS = {
    b'movie': 0, b'tvMovie': 0, b'tvSpecial': 0, b'video': 0, b'tvSeries': 1, b'tvMiniSeries': 1,
}
# Each is a bit of a title's genres, in this order.
GENRES = (
    'Action', 'Adventure', 'Animation', 'Biography', 'Comedy', 'Crime', 'Documentary', 'Drama',
    'Family', 'Fantasy', 'Film-Noir', 'Game-Show', 'History', 'Horror', 'Music', 'Musical',
    'Mystery', 'News', 'Reality-TV', 'Romance', 'Sci-Fi', 'Sport', 'Talk-Show', 'Thriller', 'War',
    'Western',
)
BITS = {genre.encode(): 1 << i for i, genre in enumerate(GENRES)}
# Fewer votes than this is as good as unrated.
MIN_VOTES = 100
# A rating counts for more the more votes it has: until this many, it is drawn to the usual one.
SURE_VOTES, USUAL_RATING = 2500, 6.5
# A film never shown in cinemas or on television needs more: fans vote streams and the like to 10.
SURE_VIDEO_VOTES = 100_000
VOTE_DAYS = 7
MAX_TITLES = 100
ORDERS = {
    'popular': 'hot DESC, votes DESC',
    'voted': 'votes DESC',
    'best': 'best DESC, votes DESC',
    'newest': 'year DESC, hot DESC, votes DESC',
}

# IMDb's files don't say which language a title was made in, but Wikidata does.
WIKIDATA = os.environ.get('WIKIDATA_URL', 'https://query.wikidata.org/sparql')
LANGUAGES_FOR = 7 * 24 * 3600
LANGUAGES = {
    'ar': 'Q13955', 'bg': 'Q7918', 'bn': 'Q9610', 'ca': 'Q7026', 'cs': 'Q9056', 'da': 'Q9035',
    'de': 'Q188', 'el': 'Q36510', 'en': 'Q1860', 'es': 'Q1321', 'et': 'Q9072', 'fa': 'Q9168',
    'fi': 'Q1412', 'fr': 'Q150', 'gu': 'Q5137', 'he': 'Q9288', 'hi': 'Q1568', 'hr': 'Q6654',
    'hu': 'Q9067', 'id': 'Q9240', 'is': 'Q294', 'it': 'Q652', 'ja': 'Q5287', 'ka': 'Q8108',
    'kn': 'Q33673', 'ko': 'Q9176', 'lt': 'Q9083', 'lv': 'Q9078', 'ml': 'Q36236', 'mr': 'Q1571',
    'ms': 'Q9237', 'ne': 'Q33823', 'nl': 'Q7411', 'no': 'Q9043 Q25167', 'pa': 'Q58635',
    'pl': 'Q809', 'pt': 'Q5146', 'ro': 'Q7913', 'ru': 'Q7737', 'si': 'Q13267', 'sk': 'Q9058',
    'sl': 'Q9063', 'sr': 'Q9299 Q9301', 'sv': 'Q9027', 'ta': 'Q5885', 'te': 'Q8097',
    'th': 'Q9217', 'tl': 'Q34057 Q33298', 'tr': 'Q256', 'uk': 'Q8798', 'ur': 'Q1617',
    'vi': 'Q9199', 'zh': 'Q7850 Q9192 Q9186 Q727694',
}

ROUTE = re.compile(
    r'^/jellyfin/imdb-ratings/([0-9a-fA-F-]{36})/(?:tt(\d{5,10})|(titles)(/languages)?)$'
)
GUIDE = re.compile(r'^/jellyfin/imdb-ratings/([0-9a-fA-F-]{36})/guide$')
MOST_ASKED = 32 << 10
known = {}
lock = threading.Lock()
# Held while a file is read into a database, as memory is short for two at once.
busy = threading.Lock()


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


def rank(db, day):
    """Says how popular each title in `db` is now, by the votes it gained over the last week, or as
    much of it as was kept. Keeps today's. In the databases, as memory is short."""
    with closing(sqlite3.connect(VOTES_DB)) as kept_votes, kept_votes:
        kept_votes.execute(
            'CREATE TABLE IF NOT EXISTS votes (day INT, id INT, votes INT, PRIMARY KEY (day, id))'
            ' WITHOUT ROWID'
        )
        kept_votes.execute('DELETE FROM votes WHERE day >= ?', (day,))
        # The last one from a week ago or longer is where this week starts.
        kept_votes.execute(
            'DELETE FROM votes WHERE day < (SELECT max(day) FROM votes WHERE day <= ?)',
            (day - VOTE_DAYS,),
        )
        first = kept_votes.execute('SELECT min(day) FROM votes').fetchone()[0]
        kept_votes.executemany(
            f'INSERT INTO votes VALUES ({day}, ?, ?)', db.execute('SELECT id, votes FROM titles')
        )
    this_year = Date.today().year

    def hotness(year, votes, before):
        # The classics gain votes every week, so a title's age counts.
        age = max(0, this_year - year) + 1
        return votes / age**2 if first is None else max(0, votes - (before or 0)) / age**0.5

    db.create_function('hotness', 3, hotness)
    db.execute('ATTACH ? AS week', (VOTES_DB,))
    db.execute(
        'UPDATE titles SET hot = hotness(year, votes,'
        ' (SELECT votes FROM week.votes WHERE day = ? AND id = titles.id))',
        (first,),
    )
    db.commit()
    db.execute('DETACH week')


def quality(kind, rating, votes):
    sure = SURE_VIDEO_VOTES if kind == b'video' else SURE_VOTES
    return (votes * rating / 10 + sure * USUAL_RATING) / (votes + sure)


def fetch_languages():
    """Downloads which titles were made in each language, where the list kept is old."""
    if (
        os.path.exists(LANGUAGES_DB)
        and time.time() - os.path.getmtime(LANGUAGES_DB) < LANGUAGES_FOR
    ):
        return
    fresh = LANGUAGES_DB + '.new'
    if os.path.exists(fresh):
        os.remove(fresh)
    try:
        with closing(sqlite3.connect(fresh)) as db, db:
            db.execute(
                'CREATE TABLE languages (language TEXT, id INT, PRIMARY KEY (language, id))'
                ' WITHOUT ROWID'
            )
            for language, items in LANGUAGES.items():
                ids = made_in(items)
                if not ids:
                    raise ValueError(f'nothing in {language}')
                db.executemany(
                    'INSERT INTO languages VALUES (?, ?)', ((language, at) for at in ids)
                )
                # Wikidata asks for one question at a time, without haste.
                time.sleep(1)
        os.replace(fresh, LANGUAGES_DB)
        log('languages updated')
    finally:
        if os.path.exists(fresh):
            os.remove(fresh)


def made_in(items):
    values = ' '.join(f'wd:{item}' for item in items.split())
    query = (
        f'SELECT DISTINCT ?i WHERE {{ VALUES ?l {{ {values} }} ?f wdt:P364 ?l; wdt:P345 ?i. }}'
    )
    request = urllib.request.Request(
        f'{WIKIDATA}?{urllib.parse.urlencode({"query": query})}',
        headers={'Accept': 'text/tab-separated-values', 'User-Agent': 'imdb-languages/1.0'},
    )
    with urllib.request.urlopen(request, timeout=90) as res:
        return {int(at) for at in re.findall(rb'^"tt(\d{5,10})"', res.read(), re.MULTILINE)}


def number(asked, name, least, most):
    """What was asked for, None if it wasn't. Raises ValueError for anything but a number."""
    value = asked.get(name)
    return None if value is None else min(max(int(value), least), most)


def matching(asked):
    """The films (`type=movie`) or shows (`type=series`) that fit, and how many there are.
    `genre`, `language`, `from` and `to` in years, `rating` times ten, `shortest` and `longest`
    in minutes, and `sort` narrow and order them; `start` and `limit` say which of them."""
    where, values = ['kind = ?'], [1 if asked.get('type') == 'series' else 0]

    def add(condition, value):
        if value is not None:
            where.append(condition)
            values.append(value)

    for genre in filter(None, asked.get('genre', '').split(',')):
        add('genres & ?', BITS[genre.encode()])
    add('year >= ?', number(asked, 'from', 1800, 3000))
    add('year <= ?', number(asked, 'to', 1800, 3000))
    add('rating >= ?', number(asked, 'rating', 0, 100))
    add('minutes >= ?', number(asked, 'shortest', 0, 100000))
    add('minutes <= ?', number(asked, 'longest', 0, 100000))
    if language := asked.get('language'):
        add('id IN (SELECT id FROM languages.languages WHERE language = ?)', language)
    order = ORDERS[asked.get('sort', 'popular')]
    start = number(asked, 'start', 0, 1000000) or 0
    limit = number(asked, 'limit', 1, MAX_TITLES) or 40
    fits = f'FROM titles WHERE {" AND ".join(where)}'
    with closing(opened()) as db:
        total = db.execute(f'SELECT count(*) {fits}', values).fetchone()[0]
        rows = db.execute(
            f'SELECT id {fits} ORDER BY {order}, id LIMIT ? OFFSET ?', (*values, limit, start)
        ).fetchall()
    return {'total': total, 'titles': [f'tt{at:07}' for (at,) in rows]}


def languages():
    """Each language with how many films and shows were made in it, the most first."""
    with closing(opened()) as db:
        return {
            'languages': db.execute(
                'SELECT language, count(*) FROM languages.languages JOIN titles USING (id)'
                ' GROUP BY language ORDER BY 2 DESC'
            ).fetchall()
        }


def opened():
    """The films and shows, with their languages where those have been downloaded."""
    db = sqlite3.connect(f'file:{DB}?mode=ro', uri=True)
    try:
        if os.path.exists(LANGUAGES_DB):
            db.execute('ATTACH ? AS languages', (f'file:{LANGUAGES_DB}?mode=ro',))
        else:
            db.execute("ATTACH ':memory:' AS languages")
            db.execute('CREATE TABLE languages.languages (language TEXT, id INT)')
    except sqlite3.Error:
        db.close()
        raise
    return db


def build(stamp):
    started = time.time()
    ratings_file, episodes_file, titles_file = map(kept, NAMES)
    fresh = os.path.join(DATA, 'episodes.new')
    try:
        # A byte per title id, its rating times ten: far smaller than a dictionary.
        ratings = bytearray(1 << 26)
        votes = {}
        with gzip.open(ratings_file, 'rt', encoding='utf-8') as lines:
            next(lines)
            for line in lines:
                title, rating, count = line.split('\t')
                at = int(title[2:])
                if int(count) >= MIN_VOTES:
                    votes[at] = int(count)
                if at >= len(ratings):
                    ratings.extend(bytes(at - len(ratings) + (1 << 20)))
                ratings[at] = round(float(rating) * 10)

        # The year each episode came out, counted from 1900 to fit a byte. 0 where it isn't known.
        years = bytearray(len(ratings))

        def read_titles(lines):
            next(lines)
            for line in lines:
                title, kind, _, _, adult, year, _, minutes, genres = line.rstrip(b'\n').split(b'\t')
                if not year.isdigit():
                    continue
                at, year = int(title[2:]), int(year)
                if kind in KINDS and adult == b'0' and at in votes:
                    bits = sum(BITS.get(genre, 0) for genre in genres.split(b','))
                    length = int(minutes) if minutes.isdigit() else None
                    best = quality(kind, ratings[at], votes[at])
                    yield at, KINDS[kind], year, length, bits, ratings[at], votes[at], best
                elif kind == b'tvEpisode' and 1900 < year < 2156 and at < len(years):
                    years[at] = year - 1900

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
            'CREATE TABLE titles (id INTEGER PRIMARY KEY, kind INT, year INT, minutes INT,'
            ' genres INT, rating INT, votes INT, hot REAL, best REAL)'
        )
        with gzip.open(titles_file, 'rb') as lines:
            db.executemany(
                'INSERT INTO titles VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)', read_titles(lines)
            )
        votes.clear()
        found = db.execute('SELECT count(*) FROM titles').fetchone()[0]
        if found < LEAST_TITLES:
            raise ValueError(f'only {found} films and shows')
        db.execute(
            'CREATE TABLE episodes (show INT, season INT, episode INT, rating INT, year INT,'
            ' PRIMARY KEY (show, season, episode)) WITHOUT ROWID'
        )
        db.execute('CREATE TABLE about (published TEXT)')
        db.executemany('INSERT OR REPLACE INTO episodes VALUES (?, ?, ?, ?, ?)', rated())
        count = db.execute('SELECT count(*) FROM episodes').fetchone()[0]
        # A file cut short or changed in shape shouldn't replace a good copy.
        if count < LEAST_EPISODES:
            raise ValueError(f'only {count} episodes')
        db.execute('INSERT INTO about VALUES (?)', (stamp,))
        db.commit()
        rank(db, int(os.path.getmtime(ratings_file) // DAY))
        db.close()
        os.replace(fresh, DB)
        for old in filter(os.path.exists, OLD_DBS):
            os.remove(old)
        log(
            f'{count} episodes, {found} films and shows from {stamp},'
            f' in {time.time() - started:.0f} s'
        )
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
                with busy:
                    build(stamp)
        except Exception as error:  # the copy there is keeps answering
            log(f'update failed: {error!r}')
            wait = RETRY_AFTER
        try:
            fetch_languages()
        except Exception as error:  # so do the languages, or there are none to choose
            log(f'languages failed: {error!r}')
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
        if len(data) > 2000 and 'gzip' in self.headers.get('Accept-Encoding', ''):
            data = gzip.compress(data, 5)
            self.send_header('Content-Encoding', 'gzip')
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

    def do_POST(self):
        match = GUIDE.match(self.path)
        try:
            size = int(self.headers.get('Content-Length', ''))
        except ValueError:
            size = 0
        if not match or not 0 < size <= MOST_ASKED:
            self.close_connection = True
            return self.answer(400 if match else 404, {'error': 'Bad question'})
        body = self.rfile.read(size)
        allowed = signed_in(match[1], self.headers.get('Authorization'))
        if not allowed:
            return self.answer(503 if allowed is None else 401, {'error': 'Not signed in'})
        try:
            return self.answer(200, guide.answered(json.loads(body)))
        except (KeyError, ValueError, TypeError):
            return self.answer(400, {'error': 'Bad question'})
        except sqlite3.Error:
            return self.answer(503, {'error': 'Still loading'})

    def do_GET(self):
        path, _, query = self.path.partition('?')
        if path == '/health':
            stamp = current()
            return self.answer(200 if stamp else 503, {'published': stamp})
        match = ROUTE.match(path)
        if not match:
            return self.answer(404, {'error': 'Not found'})
        allowed = signed_in(match[1], self.headers.get('Authorization'))
        if not allowed:
            return self.answer(503 if allowed is None else 401, {'error': 'Not signed in'})
        if match[3]:
            try:
                asked = dict(urllib.parse.parse_qsl(query))
                return self.answer(200, languages() if match[4] else matching(asked))
            except (KeyError, ValueError):
                return self.answer(400, {'error': 'Bad question'})
            except sqlite3.Error:
                return self.answer(503, {'error': 'Still loading'})
        try:
            with closing(sqlite3.connect(f'file:{DB}?mode=ro', uri=True)) as db:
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
    threading.Thread(target=guide.keep_fresh, args=(DATA, log, busy), daemon=True).start()
    log(f'listening on {PORT}')
    ThreadingHTTPServer(('', PORT), Handler).serve_forever()
