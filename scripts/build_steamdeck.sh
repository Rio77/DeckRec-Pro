#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

BUILD_IMAGE="${DECKREC_BUILD_IMAGE:-localhost/deckrec-build:1.1}"
C_FALLBACK_IMAGE="localhost/deckrec-build:1.0"
RUST_IMAGE="${DECKREC_RUST_IMAGE:-docker.io/library/rust:1.82-bullseye}"
NODE_IMAGE="${DECKREC_NODE_IMAGE:-docker.io/library/node:20-alpine}"

echo "==> [1/5] Checking Podman build image ($BUILD_IMAGE)"
if ! podman image exists "$BUILD_IMAGE"; then
  if podman image exists "$C_FALLBACK_IMAGE"; then
    echo "Image $BUILD_IMAGE not found; using $C_FALLBACK_IMAGE for C engine and $RUST_IMAGE for Rust core."
    C_IMAGE="$C_FALLBACK_IMAGE"
    USE_SEPARATE_RUST=1
  else
    echo "Building $BUILD_IMAGE from build/Containerfile..."
    podman build -f build/Containerfile -t "$BUILD_IMAGE" build
    C_IMAGE="$BUILD_IMAGE"
    USE_SEPARATE_RUST=0
  fi
else
  C_IMAGE="$BUILD_IMAGE"
  USE_SEPARATE_RUST=0
fi

echo "==> [2/5] Compiling native C engine (bin/deckrec-engine)"
podman run --rm -v "$ROOT:/work:rw" -w /work "$C_IMAGE" bash -lc '
  set -euo pipefail
  gcc -O2 -Wall -Wextra -Iengine -Ibuild/ffmpeg-static/include -I/usr/include/libdrm \
    engine/drm_capture.c engine/audio_pulse.c engine/gl_vaapi.c engine/main.c \
    build/ffmpeg-static/lib/libavformat.a \
    build/ffmpeg-static/lib/libavcodec.a \
    build/ffmpeg-static/lib/libswresample.a \
    build/ffmpeg-static/lib/libavutil.a \
    -ldrm -lgbm -lEGL -lGLESv2 -lva -lva-drm -lpulse -lm -lpthread -lz \
    -o bin/deckrec-engine
  strip bin/deckrec-engine
  chmod 0755 bin/deckrec-engine
'
./bin/deckrec-engine --capabilities

echo "==> [3/5] Compiling & testing native Rust core (bin/deckrec-core)"
if [ "$USE_SEPARATE_RUST" -eq 0 ]; then
  RUST_CMD_IMAGE="$BUILD_IMAGE"
else
  RUST_CMD_IMAGE="$RUST_IMAGE"
fi
podman run --rm -v "$ROOT:/work:rw" -w /work/rust "$RUST_CMD_IMAGE" bash -lc '
  set -euo pipefail
  cargo test --offline
  cargo build --release --offline
  cp target/release/deckrec-core /work/bin/deckrec-core
  chmod 0755 /work/bin/deckrec-core
'
./bin/deckrec-core --version

echo "==> [4/5] Building frontend bundle (dist/index.js)"
podman run --rm -v "$ROOT:/work:rw" -w /work "$NODE_IMAGE" sh -lc '
  set -euo pipefail
  if [ ! -d node_modules/qrcode-generator ]; then
    npm install --no-audit --no-fund --legacy-peer-deps
  fi
  npm run typecheck
  npm run build
'

echo "==> [5/5] Running GPU selftest, full Python test suite, and packaging ZIP"
./bin/deckrec-engine --selftest --selftest-sec 2.0 --res-mode 1080p_fit --fps 60 --profile balanced_mp4 --output /tmp/deckrec_selftest_v34.mp4
rm -f /tmp/deckrec_selftest_v34.mp4
python3 -Wd -m unittest discover -s "$ROOT/tests" -v
bash "$ROOT/scripts/package.sh"

echo "==> ALL DONE! Install ZIP from dist-release/ or run: sudo ./install.sh"
