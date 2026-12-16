#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/.."

src=demo/original.png
region='roundrectangle 120,935 1000,1244 16,16'

magick "$src" -channel RGB -evaluate multiply 0.61 +channel -depth 8 \
  "$src" \( +clone -evaluate set 0 -fill white -draw "$region" -alpha off -depth 8 \) -composite \
  -fill 'rgba(107,159,255,0.07)' -stroke '#84b3ff' -strokewidth 3 -draw "$region" \
  -strip -define png:exclude-chunk=all screenshot.png
