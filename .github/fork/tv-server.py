"""Fork only. A server with one made-up show, its IMDb ratings, a video and live channels, for the TV app's test."""
import datetime
import json
import re
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ID = "00000000-0000-0000-0000-000000000000"
BASE = f"/jellyfin/{ID}"
SHOW, SEASON = "%032x" % 1, "%032x" % 2
USER = {"Id": ID, "Name": "test", "HasPassword": False, "Policy": {"IsAdministrator": False}, "Configuration": {}}
INFO = {"Id": ID, "ServerId": ID, "ServerName": "TV test", "Version": "10.10.0", "ProductName": "Jellyfin Server",
        "StartupWizardCompleted": True}
UNSEEN = {"Played": False, "IsFavorite": False}
SERIES = {"Id": SHOW, "Name": "Made-up Show", "Type": "Series", "ProviderIds": {"Imdb": "tt0000001"},
          "UserData": UNSEEN, "ImageTags": {}, "Genres": [], "People": [], "Studios": []}
SEASONS = [{"Id": SEASON, "Name": "Season 1", "Type": "Season", "SeriesId": SHOW, "IndexNumber": 1, "ChildCount": 6,
            "UserData": UNSEEN, "ImageTags": {}}]
EPISODES = [{"Id": "%032x" % (100 + n), "Name": f"Episode number {n}", "Type": "Episode", "MediaType": "Video",
             "SeriesId": SHOW, "SeriesName": "Made-up Show", "SeasonId": SEASON, "ParentIndexNumber": 1,
             "IndexNumber": n, "PremiereDate": f"2020-01-0{n}T00:00:00Z", "UserData": UNSEEN, "ImageTags": {}}
            for n in range(1, 7)]
# Anime, which a computer upscales.
for episode in EPISODES[:3]:
    episode["ProviderIds"] = {"AniList": "1"}
    episode["RunTimeTicks"] = 2400000000
SOURCE = {"Id": "%032x" % 900, "Name": "anime", "Type": "Default", "Protocol": "Http", "Container": "mkv",
          "Path": "http://10.0.2.2:8080/anime.mkv", "IsRemote": True, "RunTimeTicks": 2400000000,
          "SupportsDirectPlay": True, "SupportsDirectStream": True, "SupportsTranscoding": False, "MediaStreams": []}
# A channel's has no end, which is what the app knows one by.
LIVE_SOURCE = {k: v for k, v in SOURCE.items() if k != "RunTimeTicks"} | {"Id": "%032x" % 901, "IsInfiniteStream": True}
# One sign-in to approve at a time.
CODE = {"Code": "123456", "Secret": "quick", "Authenticated": False}
RATINGS = [[1, n, 8 + n / 10, 2020] for n in range(1, 7)]

# Enough groups for the app to sort them into categories, with a few channels in each.
GROUPS = [f"{country}| {name}" for country in ("CA", "US", "UK", "ASIA")
          for name in ("NEWS", "KIDS", "CINEMA", "SPORTS EN", "NBA PPV", "SOCCER PPV", "MUSIC", "GENERAL", "24/7 SHOWS")]
LIVE = {"Id": "%032x" % 77, "Name": "Live TV", "Type": "CollectionFolder", "CollectionType": "livetv", "ImageTags": {},
        "aiostreams": {"groups": True, "guide": True}}
CHANNELS = [{"Id": "%032x" % (5000 + g * 20 + n), "Name": f"{group.split('| ')[1]} channel {n + 1}", "Type": "TvChannel",
             "ChannelType": "TV", "MediaType": "Video", "ChannelNumber": str(g * 20 + n + 1), "UserData": UNSEEN,
             "ImageTags": {}, "Genres": [group]} for g, group in enumerate(GROUPS) for n in range(20)]


def programmes(ids):
    """An hour each, named after the hour they start at."""
    hour = datetime.datetime.now(datetime.timezone.utc).replace(minute=0, second=0, microsecond=0)
    starts = [hour + datetime.timedelta(hours=n) for n in range(-3, 30)]
    return listed([{"Id": "%032x" % (int(at, 16) * 1000 + n), "Name": f"Programme {n + 1}", "Type": "Program", "ChannelId": at,
                    "Overview": "What this programme is about, over a line or two.", "ImageTags": {},
                    "StartDate": f"{start:%Y-%m-%dT%H:%M:%SZ}",
                    "EndDate": f"{start + datetime.timedelta(hours=1):%Y-%m-%dT%H:%M:%SZ}"}
                   for at in ids for n, start in enumerate(starts)])


def listed(items):
    return {"Items": items, "TotalRecordCount": len(items), "StartIndex": 0}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def answer(self, body, status=200):
        body = b"" if body is None else json.dumps(body).encode()
        self.send_response(status)
        for name, value in (("Content-Type", "application/json"), ("Content-Length", str(len(body))),
                            ("Access-Control-Allow-Origin", "*"), ("Access-Control-Allow-Headers", "*"),
                            ("Access-Control-Allow-Methods", "*")):
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.answer(None)

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or "{}")
        session = {"User": USER, "AccessToken": "test", "ServerId": ID, "SessionInfo": {}}
        phone = "TV setup" in self.headers.get("Authorization", "")
        if "/LiveTv/Programs" in self.path:
            return self.answer(programmes([i.replace("-", "") for i in body.get("ChannelIds", [])]))
        if "/PlaybackInfo" in self.path:
            source = LIVE_SOURCE if any(c["Id"] in self.path.replace("-", "") for c in CHANNELS) else SOURCE
            return self.answer({"MediaSources": [source], "PlaySessionId": "test"})
        if "AuthenticateByName" in self.path:
            # Only the phone's page is asked for the password.
            if phone and body.get("Pw") != "made-up":
                return self.answer({}, 401)
            return self.answer({**session, "AccessToken": "phone"} if phone else session)
        if "AuthenticateWithQuickConnect" in self.path:
            return self.answer(session if CODE["Authenticated"] else {}, 200 if CODE["Authenticated"] else 401)
        if "QuickConnect/Initiate" in self.path:
            CODE["Authenticated"] = False
            return self.answer(CODE)
        if "QuickConnect/Authorize" in self.path:
            right = f"code={CODE['Code']}" in self.path and 'Token="phone"' in self.headers.get("Authorization", "")
            CODE["Authenticated"] = right
            return self.answer(right)
        self.answer({})

    def do_GET(self):
        if "/stream?" in self.path:
            self.send_response(302)
            self.send_header("Location", SOURCE["Path"])
            self.send_header("Content-Length", "0")
            return self.end_headers()
        path, _, query = self.path.partition("?")
        if path.startswith("/jellyfin/imdb-ratings/"):
            return self.answer({"episodes": RATINGS})
        path = path.removeprefix(BASE)
        plain = path.replace("-", "")
        if path.startswith("/System/Info"):
            return self.answer(INFO)
        if path in ("/Users/Me", f"/Users/{ID}"):
            return self.answer(USER)
        if path == "/Users/Public":
            return self.answer([USER])
        if path == "/QuickConnect/Enabled":
            return self.answer(True)
        if path == "/QuickConnect/Connect":
            return self.answer(CODE)
        asked = {k.lower(): v for k, v in urllib.parse.parse_qsl(query)}
        if path.endswith("Views"):
            return self.answer(listed([LIVE]))
        if path == "/Genres":
            return self.answer(listed([{"Id": "%032x" % (400 + g), "Name": name, "Type": "Genre"} for g, name in enumerate(GROUPS)]))
        if path == "/LiveTv/Channels":
            group = asked.get("genreids", "").replace("-", "")
            start = int(asked.get("startindex", 0))
            found = [c for c in CHANNELS if not group or "%032x" % (400 + GROUPS.index(c["Genres"][0])) == group]
            found = [] if asked.get("isfavorite") else found
            page = found[start:start + int(asked.get("limit", 100))]
            return self.answer({"Items": page, "TotalRecordCount": len(found), "StartIndex": start})
        if path == "/Shows/NextUp":
            return self.answer(listed(EPISODES[2:3]))
        if path.endswith("/Seasons"):
            return self.answer(listed(SEASONS))
        if path.endswith("/Episodes"):
            return self.answer(listed(EPISODES))
        for item in (SERIES, *SEASONS, *EPISODES, *CHANNELS):
            if re.search(f"/Items/{item['Id']}$", plain):
                return self.answer(item)
            if path == "/Items" and f"ids={item['Id']}" in query.replace("-", "").lower():
                return self.answer(listed([item]))
        self.answer(listed([]))

    def log_message(self, format, *args):
        print(self.command, self.path, flush=True)


ThreadingHTTPServer(("0.0.0.0", 8795), Handler).serve_forever()
