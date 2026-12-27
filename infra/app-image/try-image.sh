#!/bin/bash
# Makes a short video from the sample brief inside the image, under the limits a server sets:
# a disk that can only be read, no network, no special rights and a user without a name.
# It is free: the script and the voice are stand-ins.
#
#   infra/app-image/try-image.sh [<image>]
set -euo pipefail

image="${1:-briefrender-app:local}"
videos="$(mktemp -d)"
# The files belong to the user in the container, so only that user can delete them.
clean_up() {
  docker run --rm --user 12345:12345 --network none --volume "$videos:/videos" "$image" \
    find /videos -mindepth 1 -delete || true
  rm -rf "$videos"
}
trap clean_up EXIT
# The user in the container is not the one who made this folder.
chmod 777 "$videos"

briefrender() {
  docker run --rm --init \
    --user 12345:12345 --read-only --network none \
    --cap-drop ALL --security-opt no-new-privileges --pids-limit 512 \
    --volume "$videos:/videos" \
    "$image" node apps/cli/src/main.ts "$@"
}

sample=apps/media-executor/src/brief-deck/samples/week-of-pull-requests.brief.json
briefrender brief "$sample" --out /videos/first
briefrender plan /videos/first --stand-in
briefrender voice /videos/first --driver silence
briefrender render /videos/first
test -s "$videos/first/video.mp4"

# LibreOffice and poppler are only used for a .pptx, so they need a deck of their own.
deck="$(find apps/media-executor/fixtures/decks -name '*.pptx' | sort | head -n 1)"
cp "$deck" "$videos/deck.pptx"
chmod 644 "$videos/deck.pptx"
decomposed="$(briefrender decompose /videos/deck.pptx --out /videos/from-deck)"
echo "$decomposed"
# Without LibreOffice this command still succeeds, so its own words are checked.
grep -q 'Slide images: rendered' <<<"$decomposed"

echo "The image works: it made a video and drew a deck's slides."
