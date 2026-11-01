#!/usr/bin/env bash
# Builds the phone app as a debug-signed APK with the Android SDK's command-line tools.
#   android/build.sh        build/qr-sort.apk, from the app built into dist/
#   android/build.sh deps   only fetch the Java library and bring in the printer protocol (also
#                           used by the desktop tests)
set -euo pipefail
cd "$(dirname "$0")"

SDK=${ANDROID_HOME:-$HOME/Android}
TOOLS=$SDK/build-tools/34.0.0
PLATFORM=$SDK/platforms/android-33/android.jar
# The printer protocol is the thermal-printer checkout's Java port of tprint.py, next to it.
TPRINT=${TPRINT:-$HOME/thermal-printer/tprint.py}
PROTOCOL=$(dirname "$TPRINT")/android/src/tprint/app
OUT=build
DEPS=$OUT/deps
GEN=$OUT/gen/qrsort/app
MAVEN=https://repo1.maven.org/maven2

fetch() { # file, maven path, sha256
    if [ -f "$DEPS/$1" ] && echo "$3  $DEPS/$1" | sha256sum -c --status; then
        return
    fi
    mkdir -p "$DEPS"
    curl -sSfL -o "$DEPS/$1.part" "$MAVEN/$2"
    echo "$3  $DEPS/$1.part" | sha256sum -c --quiet
    mv "$DEPS/$1.part" "$DEPS/$1"
}

# xz 1.9, not 1.10: some 1.10 classes carry nameless MethodParameters entries, which crash d8 8.2.
fetch xz.jar org/tukaani/xz/1.9/xz-1.9.jar \
    211b306cfc44f8f96df3a0a3ddaf75ba8c5289eed77d60d72f889bb855f535e5

# Raster, BtPrinter and Bluetooth, moved into this app's package: their members are package-private.
rm -rf "$OUT/gen"
mkdir -p "$GEN"
for f in Raster BtPrinter Bluetooth; do
    if [ ! -f "$PROTOCOL/$f.java" ]; then
        echo "missing $PROTOCOL/$f.java (TPRINT names thermal-printer's tprint.py)" >&2
        exit 1
    fi
    sed 's/^package tprint\.app;$/package qrsort.app;/' "$PROTOCOL/$f.java" > "$GEN/$f.java"
    grep -q '^package qrsort\.app;$' "$GEN/$f.java" || { echo "$f.java: unexpected package" >&2; exit 1; }
done
[ "${1:-}" = deps ] && exit 0

for f in "$TOOLS/aapt2" "$TOOLS/d8" "$PLATFORM"; do
    [ -e "$f" ] || { echo "missing $f (set ANDROID_HOME; needs build-tools 34.0.0, android-33)" >&2; exit 1; }
done
[ -f ../dist/index.html ] || { echo "no dist/index.html; run mise run build first" >&2; exit 1; }

rm -rf "$OUT/assets" "$OUT/classes" "$OUT/dex"
mkdir -p "$OUT/assets" "$OUT/classes" "$OUT/dex"
# The built app as the browser gets it, less the source maps.
cp -r ../dist "$OUT/assets/web"
find "$OUT/assets/web" -name '*.map' -delete

"$TOOLS/aapt2" compile --dir res -o "$OUT/res.zip"
"$TOOLS/aapt2" link -I "$PLATFORM" --manifest AndroidManifest.xml -A "$OUT/assets" \
    --min-sdk-version 26 --target-sdk-version 33 --version-code 1 --version-name 0.1 \
    --debug-mode -o "$OUT/base.apk" "$OUT/res.zip"

javac --release 8 -Xlint:-options -encoding UTF-8 -d "$OUT/classes" \
    -cp "$PLATFORM:$DEPS/xz.jar" $(find src "$OUT/gen" -name '*.java')
"$TOOLS/d8" --min-api 26 --lib "$PLATFORM" --output "$OUT/dex" \
    $(find "$OUT/classes" -name '*.class') "$DEPS/xz.jar"

cp "$OUT/base.apk" "$OUT/unaligned.apk"
zip -qj "$OUT/unaligned.apk" "$OUT/dex/classes.dex"
"$TOOLS/zipalign" -f 4 "$OUT/unaligned.apk" "$OUT/aligned.apk"

KS=$HOME/.android/debug.keystore
if [ ! -f "$KS" ]; then
    mkdir -p "$(dirname "$KS")"
    keytool -genkeypair -keystore "$KS" -alias androiddebugkey -storepass android \
        -keypass android -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Android Debug,O=Android,C=US"
fi
"$TOOLS/apksigner" sign --ks "$KS" --ks-pass pass:android --ks-key-alias androiddebugkey \
    --key-pass pass:android --out "$OUT/qr-sort.apk" "$OUT/aligned.apk"
rm -f "$OUT/unaligned.apk" "$OUT/aligned.apk" "$OUT/qr-sort.apk.idsig"
echo "built android/$OUT/qr-sort.apk ($(du -k "$OUT/qr-sort.apk" | cut -f1) KB)"
