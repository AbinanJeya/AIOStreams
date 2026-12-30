"""Fork only: a TV guide for a provider's channels, from EPGShare01's XMLTV files.

A provider's channels and the guide's share no ids, so they are matched by name, within the
country the channel's group starts with. No match is better than a wrong one: a name has to be the
same but for words such as HD, and a US station has to carry the network its name says.
"""
import gzip
import os
import re
import sqlite3
import threading
import time
import unicodedata
import urllib.error
import urllib.request
from calendar import timegm
from contextlib import closing
from xml.parsers import expat

FILES = os.environ.get(
    'GUIDE_FILES', 'https://epgshare01.online/epgshare01/epg_ripper_{}.xml.gz'
)
# The files for each country, the best first. A channel is looked for in each until it is found.
COUNTRIES = {
    'CA': ('CA2', 'US2'),
    'US': ('US2', 'US_LOCALS1'),
    'UK': ('UK1',),
    'ASIA': ('IN1', 'IN4', 'CA2', 'US2', 'UK1'),
}
LOCALS = 'US_LOCALS1'
CHECK_EVERY = 3 * 3600
# Far more than the largest holds, for a file that never ends.
MOST_BYTES = 4 << 30
# A file cut short or changed in shape has fewer.
LEAST_PROGRAMMES = 1000
MOST_CHANNELS, MOST_PROGRAMMES = 60, 400
MOST_ABOUT = 400

# The small raised letters providers write qualities in.
RAISED = re.compile('[\u00b2\u00b3\u00b9\u02b0-\u02ff\u1d2c-\u1d7f\u1d9b-\u1dbf\u2070-\u209f]+')
# `CA EN: `, `UK: ` and the like, which say whose list a channel is of.
WHOSE = re.compile(r'^(?:[A-Z0-9&+/ -]{1,14}: *)+')
QUALITY = re.compile(
    r'\b(?:HD|SD|FHD|UHD|HDTV|4K|8K|RAW|HEVC|H265|VIP|(?:\d\d)?FPS|3840P|1080P|720P|BACKUP|BK)\b'
)
# Left out only where the name with them isn't found.
FILLER = re.compile(r'\b(?:THE|TV|CHANNEL|NETWORK|EAST|USA?|CANADA|UK)\b')
LATER = re.compile(r'\+ ?1\b')
WEST = 3 * 3600
CALL = re.compile(r'\b([KW][A-Z]{2,3})\b')
NOT_CALLS = {'WEST', 'WILD', 'WWE', 'WOW', 'KIDS', 'WAR', 'WEB', 'KEY', 'WILL', 'WITH', 'KING'}
# The networks' own logos, which the stations that carry them have in the guide.
NETWORKS = {
    's28708': 'ABC', 's28717': 'NBC', 's10991': 'NBC', 's28711': 'CBS', 's28719': 'FOX',
    's53098': 'CW', 's32356': 'PBS', 's73245': 'TELEMUNDO', 's11118': 'UNIVISION',
}
NETWORK = re.compile(r'\b(ABC|NBC|CBS|FOX|CW|PBS|TELEMUNDO|UNIVISION)(?:\b|(?=\d))')
# Written one way by providers and another by the guide.
ALIASES = dict(pair.split(':') for pair in (
    'CSPAN1:CSPAN EPIX:MGMPLUS EPIXHITS:MGMPLUSHITS FAMILYJR:FAMILYJUNIOR BNN:BNNBLOOMBERG'
    ' NATGEO:NATIONALGEOGRAPHIC NATGEOWILD:NATIONALGEOGRAPHICWILD MSNBC:MSNOW NBCMSNOW:MSNOW'
    ' SPNET1:SPNETONE SPNETNEWYORK:SNYSPNETNEWYORK ESPNNEWS:ESPNEWS SUNDANCE:SUNDANCETV'
    ' SHOWTIME:PARAMOUNTPLUSWITHSHOWTIME HGTV:HOMEANDGARDENTELEVISION E:EENTERTAINMENTTELEVISION'
    ' NBCGOLF:GOLFCHANNEL NBCGOLFCHANNEL:GOLFCHANNEL CITYCALGARY:CITYTVCALGARY'
    ' STARZBLACK:STARZINBLACK IDINVESTIGATIONDISCOVERY:INVESTIGATIONDISCOVERY'
    ' SKYSPMAINEVENT:SKYSPMAINEV SKYSPPREMIERLEAGUE:SKYSPPL SKYSPFOOTBALL:SKYSPFBALL'
    ' DISCOVERYHISTORY:DISCHISTORY DISCOVERYSCIENCE:DISCSCIENCE DISCOVERYTURBO:DISCTURBO'
    ' BBCONEWALES:BBCONEWAL BBCTWOWALES:BBCTWOWAL DAVE:UANDDAVE ALIBI:UANDALIBI GOLD:UANDGOLD'
    ' DRAMA:UANDDRAMA YESTERDAY:UANDYESTERDAY EDEN:UANDEDEN W:UANDW CARTOONNETWORK:CARTOONNETWRK'
    ' MAZAVILMANORAMA:MAZHAVILMANORAMA RAJMUSIC:RAJMUSIX CHARDIKALAHTIMESTV:CHARDIKALATIMETV'
    ' MH1SHARADDHA:MH1SHRADDHA NEWS18PUNJABI:NEWS18PUNJAB GLOBALPUNJABI:GLOBALPUNJAB'
    ' ZEEPUNJABHARYANA:ZEEPUNJABHARYANAHP COLORSGUJRATI:COLORSGUJARATI HARVESTTV247:HARVESTTV24X7'
    ' MAHAABHAKTI:MAHAABHAKTHI CNBCAAWAZ:CNBCAWAAZ CNBCBAZAR:CNBCBAJAR STARPARVAH:STARPRAVAH'
    ' FAKHTMARATHI:FAKTMARATHI SIRIPPOLI:SIRIPOLI MADHIMUGHAMTV:MADHIMUGAMTV'
    ' DDPODHIGAI:DD5PODHIGAI DDSAPTGIRI:DDSAPTAGIRI BALLEBALETV:BALLEBALLETV ZEEMARTHI:ZEEMARATHI'
    ' RUPOSHIBANGLA:RUPASHIBANGLA HAREKRISHNA:HAREKRSNA PUTHUYUGAMTV:PUTHUYUGAM'
).split())
NUMBERS = {'1': 'ONE', '2': 'TWO', '3': 'THREE', '4': 'FOUR'}

tables = {}
lock = threading.Lock()


def plain(name):
    text = unicodedata.normalize('NFKD', RAISED.sub(' ', name)).encode('ascii', 'ignore').decode()
    return ' '.join(text.upper().split())


def squeezed(text):
    text = re.sub(r'[^A-Z0-9]', '', text.replace('&', ' AND ').replace('+', ' PLUS '))
    text = re.sub(r'^BBC([1-4])(?!\d)', lambda m: 'BBC' + NUMBERS[m[1]], text)
    text = re.sub(r'SPORTS?', 'SP', text)
    return text.removesuffix('HD') if len(text) > 5 else text


def keys(text):
    """The ways a plain name is looked for: as it is but for its quality, then without filler."""
    text = re.sub(r'\[[^]]*\]|\((?:[A-Z]{1,2}|EAST|USA?|CANADA)\)', ' ', text)
    text = QUALITY.sub(' ', text)
    exact, loose = squeezed(text), squeezed(FILLER.sub(' ', text))
    return exact, loose if len(loose) > 2 or loose == exact else ''


class Table:
    """What one file has: its channels in memory, and their programmes in a database."""

    def __init__(self, path):
        self.path = path
        self.exact, self.loose, self.calls = {}, {}, {}
        with closing(self.opened()) as db:
            self.published = db.execute('SELECT published FROM about').fetchone()[0]
            channels = db.execute('SELECT id, name, logo FROM channels').fetchall()
        shared = set()
        for at, name, logo in channels:
            exact, loose = keys(plain(name))
            self.exact.setdefault(exact, at)
            # A name only alike without filler has to be one channel's, HD or not.
            if self.loose.setdefault(loose, (at, exact))[1] != exact:
                shared.add(loose)
            if call := re.match(r'([KW][A-Z]{2,3})(?:-(DT|CD|LD|D)(\d*))?$', plain(name)):
                rank = ('DT', 'CD', 'LD', 'D', None).index(call[2]), int(call[3] or 0)
                network = NETWORKS.get(logo.split('_')[0])
                self.calls.setdefault(call[1], []).append((rank, at, network))
        for loose in shared | {''}:
            self.loose.pop(loose, None)
        for stations in self.calls.values():
            stations.sort()

    def opened(self):
        return sqlite3.connect(f'file:{self.path}?mode=ro', uri=True)

    def station(self, call, network, part=None):
        """The part of a station that carries the network, or its main one where that isn't known."""
        stations = self.calls.get(call, [])
        if part and part != '1':
            return next((at for rank, at, _ in stations if rank[1] == int(part)), None)
        for _, at, carries in stations:
            if network and carries == network:
                return at
        if stations and not (network and stations[0][2]):
            return stations[0][1]

    def programmes(self, at, start, end):
        with closing(self.opened()) as db:
            return db.execute(
                'SELECT start, stop, t.text, a.text FROM programmes'
                ' JOIN texts t ON t.id = title JOIN texts a ON a.id = about'
                ' WHERE channel = ? AND start < ? AND stop > ? ORDER BY start LIMIT ?',
                (at, end, start, MOST_PROGRAMMES),
            ).fetchall()


def renamed(key, ready):
    """What the guide calls it, where it has nothing by the provider's name."""
    other = ALIASES.get(key)
    if other and not any(key in table.exact for _, table in ready):
        if any(other in table.exact for _, table in ready):
            return other
    return key


def found(name, group):
    """The table, the channel in it and how many seconds later it shows it, or None."""
    country = plain(group).partition('|')[0].strip()
    text = WHOSE.sub('', plain(name))
    late = 3600 if LATER.search(text) else 0
    with lock:
        ready = [(file, tables[file]) for file in COUNTRIES.get(country, ()) if file in tables]
    network = NETWORK.search(text)
    if country == 'US' and (network or '(' in text):
        # The station a name gives in brackets, or after a network: never another's guide.
        bracketed = re.search(r'\((?!WEST\b)([KW][A-Z]{2,3})(?:-(?:DT|CD|LD)(\d*))?(?:/[KW][A-Z/]+)?\)', text)
        calls = [bracketed[1]] if bracketed else CALL.findall(text) if network else []
        for call in calls:
            if call not in NOT_CALLS or bracketed:
                table = dict(ready).get(LOCALS)
                part = bracketed and bracketed[2]
                at = table and table.station(call, network and network[1], part)
                if at or bracketed:
                    return (table, at, 0) if at else None
    tries = [(text, 0)]
    # NBC's owner has its other channels listed under it: `NBC BRAVO (WEST)`.
    if country == 'US' and text.startswith('NBC ') and not re.search('SPORT|GOLF|NEWS', text):
        text = text[4:]
        tries.append((text, 0))
    if late:
        tries.append((LATER.sub('', text), late))
    # The Pacific feed has its own guide for some, and is three hours behind for the rest.
    if country == 'US' and re.search(r'\bWEST\b', text) and not re.search('SPORT|WESTERN', text):
        tries.append((re.sub(r'\bWEST\b', 'PACIFIC', text), 0))
        tries.append((re.sub(r'\bWEST\b', '', text), WEST))
    for wanted, shift in tries:
        exact, loose = (renamed(key, ready) for key in keys(wanted))
        if len(exact) < 2 or exact.isdigit():
            continue
        for file, table in ready:
            if file != LOCALS and exact in table.exact:
                return table, table.exact[exact], shift
        for file, table in ready:
            if file != LOCALS and loose and (loose in table.loose or loose in table.exact):
                at = table.exact.get(loose) or table.loose[loose][0]
                return table, at, shift
    return None


def answered(asked):
    """Each channel's programmes between two times, in the order asked: start, end, title, about."""
    start, end = int(asked['from']), int(asked['to'])
    out = []
    for name, group in asked['channels'][:MOST_CHANNELS]:
        match = found(str(name)[:200], str(group)[:200])
        if not match:
            out.append([])
            continue
        table, at, late = match
        rows = table.programmes(at, start - late, end - late)
        out.append([[a + late, b + late, title, about] for a, b, title, about in rows])
    return {'channels': out}


def moment(text):
    """`20261229060000 +0000` in seconds."""
    at = timegm(time.strptime(text[:14], '%Y%m%d%H%M%S'))
    zone = text[14:].strip()
    if re.fullmatch(r'[+-]\d{4}', zone):
        away = int(zone[1:3]) * 3600 + int(zone[3:]) * 60
        at -= away if zone[0] == '+' else -away
    return at


class Limited:
    """A file that ends where it has gone on too long."""

    def __init__(self, inner):
        self.inner, self.left = inner, MOST_BYTES

    def read(self, size):
        data = self.inner.read(size)
        self.left -= len(data)
        if self.left < 0:
            raise ValueError('too long')
        return data


def read(file, db):
    """Puts an XMLTV file into a new database, as it comes. How many programmes it had."""
    db.execute('PRAGMA journal_mode=OFF')
    db.execute('CREATE TABLE about (published TEXT)')
    db.execute('CREATE TABLE channels (id INTEGER PRIMARY KEY, name TEXT, logo TEXT)')
    db.execute('CREATE TABLE texts (id INTEGER PRIMARY KEY, text TEXT)')
    db.execute(
        'CREATE TABLE programmes (channel INT, start INT, stop INT, title INT, about INT,'
        ' PRIMARY KEY (channel, start)) WITHOUT ROWID'
    )
    channels, texts, rows, now, parts = {}, {}, [], {}, []
    count = 0

    def text(value):
        # Stations share most of their programmes. A hash is far smaller to keep than the text.
        mark = hash(value)
        if mark not in texts:
            texts[mark] = len(texts) + 1
            db.execute('INSERT INTO texts VALUES (?, ?)', (texts[mark], value))
        return texts[mark]

    def save():
        db.executemany('INSERT OR IGNORE INTO programmes VALUES (?, ?, ?, ?, ?)', rows)
        rows.clear()

    def begin(name, attributes):
        parts.clear()
        if name in ('channel', 'programme'):
            now.clear()
            now.update(attributes)
        elif name == 'icon' and 'icon' not in now:
            now['icon'] = attributes.get('src', '').rsplit('/', 1)[-1].partition('?')[0]

    def finish(name):
        nonlocal count
        if name in ('display-name', 'title', 'desc'):
            now.setdefault(name, ' '.join(''.join(parts).split()))
        elif name == 'channel':
            channels[now['id']] = len(channels) + 1
            db.execute(
                'INSERT INTO channels VALUES (?, ?, ?)',
                (len(channels), now.get('display-name') or now['id'], now.get('icon', '')),
            )
        elif name == 'programme' and now.get('title') and now.get('channel') in channels:
            start, stop = moment(now['start']), moment(now['stop'])
            if stop > start:
                about = now.get('desc', '')[:MOST_ABOUT]
                rows.append(
                    (channels[now['channel']], start, stop, text(now['title']), text(about))
                )
                count += 1
                if len(rows) > 5000:
                    save()

    parser = expat.ParserCreate()
    parser.StartElementHandler = begin
    parser.EndElementHandler = finish
    parser.CharacterDataHandler = parts.append
    parser.ParseFile(file)
    save()
    return count


def update(folder, name, log):
    """Downloads a file where it is newer than what is kept."""
    path = os.path.join(folder, f'guide-{name}.db')
    if name not in tables and os.path.exists(path):
        try:
            with lock:
                tables[name] = Table(path)
        except (sqlite3.Error, TypeError):
            os.remove(path)
    request = urllib.request.Request(FILES.format(name), headers={'User-Agent': 'tv-guide/1.0'})
    if name in tables and tables[name].published:
        request.add_header('If-Modified-Since', tables[name].published)
    fresh = path + '.new'
    if os.path.exists(fresh):
        os.remove(fresh)
    started = time.time()
    try:
        with urllib.request.urlopen(request, timeout=60) as res:
            with closing(sqlite3.connect(fresh)) as db:
                count = read(Limited(gzip.GzipFile(fileobj=res)), db)
                if count < LEAST_PROGRAMMES:
                    raise ValueError(f'only {count} programmes')
                db.execute('INSERT INTO about VALUES (?)', (res.headers.get('Last-Modified'),))
                db.commit()
        os.replace(fresh, path)
        table = Table(path)
        with lock:
            tables[name] = table
        log(f'guide {name}: {count} programmes, in {time.time() - started:.0f} s')
    except urllib.error.HTTPError as error:
        if error.code != 304:
            raise
    finally:
        if os.path.exists(fresh):
            os.remove(fresh)


def keep_fresh(folder, log, busy):
    """`busy` is held while a file is read, as memory is short for more than one thing at a time."""
    names = list(dict.fromkeys(name for files in COUNTRIES.values() for name in files))
    while True:
        for name in names:
            try:
                with busy:
                    update(folder, name, log)
            except Exception as error:  # the copy there is keeps answering
                log(f'guide {name} failed: {error!r}')
        time.sleep(CHECK_EVERY)
