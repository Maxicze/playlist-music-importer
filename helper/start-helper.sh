#!/usr/bin/env sh
# Music Importer helper for Foundry VTT (Linux / macOS)
cd "$(dirname "$0")" || exit 1
command -v node >/dev/null 2>&1 || { echo "Node.js is not installed (https://nodejs.org)"; exit 1; }
command -v yt-dlp >/dev/null 2>&1 || [ -x bin/yt-dlp ] || echo "[!] yt-dlp not found (pip install -U yt-dlp / brew install yt-dlp)"
command -v ffmpeg >/dev/null 2>&1 || [ -x bin/ffmpeg ] || echo "[!] ffmpeg not found - format conversion will not work"
exec node server.js "$@"
