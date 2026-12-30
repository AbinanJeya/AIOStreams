"""Prints the compose file, with the code inside it so that a stack needs no other file."""
import hashlib
import pathlib

files = {
    name: pathlib.Path(__file__).with_name(f'{name}.py').read_text(encoding='utf-8')
    for name in ('server', 'guide')
}
version = hashlib.sha256(''.join(files.values()).encode()).hexdigest()[:12]


def inside(name):
    # Compose fills in $NAME, so a dollar sign is written twice.
    lines = files[name].replace('$', '$$').splitlines()
    return '\n'.join(('      ' + line).rstrip() for line in lines)


print(f"""services:
  imdb-ratings:
    image: python:3.13-alpine
    container_name: imdb-ratings
    command: ["python", "-u", "/server.py"]
    environment:
      # AIOMetadata, which says whether whoever asks is signed in.
      JELLYFIN_URL: http://aiometadata:3232/jellyfin
      # Of the code. Compose keeps the old container when only the code below changes.
      VERSION: "{version}"
    configs:
      - source: server
        target: /server.py
      - source: guide
        target: /guide.py
    volumes:
      - data:/data
    networks:
      - pangolin_frontend
    restart: unless-stopped
    mem_limit: 512m
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    healthcheck:
      test: ["CMD", "wget", "-qO", "/dev/null", "http://127.0.0.1:8080/health"]
      interval: 1m
      start_period: 5m

configs:
  server:
    content: |
{inside('server')}
  guide:
    content: |
{inside('guide')}

volumes:
  data:

networks:
  pangolin_frontend:
    external: true""")
