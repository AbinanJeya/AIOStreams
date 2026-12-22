"""Prints the compose file, with server.py inside it so that a stack needs no other file."""
import hashlib
import pathlib

code = pathlib.Path(__file__).with_name('server.py').read_text(encoding='utf-8')
version = hashlib.sha256(code.encode()).hexdigest()[:12]
# Compose fills in $NAME, so a dollar sign is written twice.
body = '\n'.join(('      ' + line).rstrip() for line in code.replace('$', '$$').splitlines())
print(f"""services:
  imdb-ratings:
    image: python:3.13-alpine
    container_name: imdb-ratings
    command: ["python", "-u", "/server.py"]
    environment:
      # AIOMetadata, which says whether whoever asks is signed in.
      JELLYFIN_URL: http://aiometadata:3232/jellyfin
      # Of server.py. Compose keeps the old container when only the code below changes.
      VERSION: "{version}"
    configs:
      - source: server
        target: /server.py
    volumes:
      - data:/data
    networks:
      - pangolin_frontend
    restart: unless-stopped
    mem_limit: 256m
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    healthcheck:
      test: ["CMD", "wget", "-qO", "/dev/null", "http://127.0.0.1:8080/health"]
      interval: 1m
      start_period: 5m

configs:
  server:
    content: |
{body}

volumes:
  data:

networks:
  pangolin_frontend:
    external: true""")
