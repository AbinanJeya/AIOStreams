"""Fork only. A server with one made-up show, its IMDb ratings and a video, for the TV app's test."""
import json
import re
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
# One sign-in to approve at a time.
CODE = {"Code": "123456", "Secret": "quick", "Authenticated": False}
RATINGS = [[1, n, 8 + n / 10, 2020] for n in range(1, 7)]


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
        if "/PlaybackInfo" in self.path:
            return self.answer({"MediaSources": [SOURCE], "PlaySessionId": "test"})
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
        if path == "/Shows/NextUp":
            return self.answer(listed(EPISODES[2:3]))
        if path.endswith("/Seasons"):
            return self.answer(listed(SEASONS))
        if path.endswith("/Episodes"):
            return self.answer(listed(EPISODES))
        for item in (SERIES, *SEASONS, *EPISODES):
            if re.search(f"/Items/{item['Id']}$", plain):
                return self.answer(item)
            if path == "/Items" and f"ids={item['Id']}" in query.replace("-", "").lower():
                return self.answer(listed([item]))
        self.answer(listed([]))

    def log_message(self, format, *args):
        print(self.command, self.path, flush=True)


ThreadingHTTPServer(("0.0.0.0", 8795), Handler).serve_forever()
