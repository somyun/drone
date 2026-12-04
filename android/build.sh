#!/usr/bin/env bash
# '웨이포인트 넣기' APK 빌드 (Gradle 없이 Android SDK 도구만 사용) — Git Bash에서 실행
#   bash android/build.sh
# 결과: app/dronewp.apk (GitHub Pages로 배포되어 조종기 Firefox에서 바로 받을 수 있음)
#
# 서명 키는 저장소에 넣지 않습니다: %USERPROFILE%\.android\dronewp-release.jks (+ .pass)
# 같은 키로 서명해야 조종기에서 업데이트 설치가 됩니다. 키를 잃어버리면 앱을 지우고 다시 설치해야 합니다.
set -euo pipefail

VERSION_CODE="${VERSION_CODE:-8}"
VERSION_NAME="${VERSION_NAME:-2.6}"

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/.." && pwd)"
SDK="${ANDROID_SDK:-$LOCALAPPDATA/Android/Sdk}"
BT="$SDK/build-tools/$(ls "$SDK/build-tools" | sort -V | tail -1)"
PLATFORM="$SDK/platforms/android-35/android.jar"
export JAVA_HOME="${JAVA_HOME:-/c/Program Files/Android/Android Studio/jbr}"
JBIN="$JAVA_HOME/bin"
KS="$USERPROFILE/.android/dronewp-release.jks"
KSPASS_FILE="$USERPROFILE/.android/dronewp-release.pass"

# 한글 경로 문제를 피하려고 임시(영문) 폴더에서 빌드
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
cp -r "$HERE/res" "$HERE/src" "$HERE/AndroidManifest.xml" "$WORK/"
# 웹앱 파일을 앱 안(assets/www)에 내장
mkdir -p "$WORK/assets/www"
cp -r "$REPO/index.html" "$REPO/css" "$REPO/js" "$REPO/vendor" "$REPO/icon.svg" "$REPO/manifest.webmanifest" "$WORK/assets/www/"
cd "$WORK"

# 서명 키 (없으면 한 번 생성)
if [ ! -f "$KS" ]; then
  mkdir -p "$(dirname "$KS")"
  python -c "import secrets; print(secrets.token_urlsafe(24))" > "$KSPASS_FILE"
  "$JBIN/keytool" -genkeypair -keystore "$KS" -alias dronewp -keyalg RSA -keysize 2048 -validity 20000 \
    -dname "CN=Drone Waypoint Installer" -storepass "$(cat "$KSPASS_FILE")" -keypass "$(cat "$KSPASS_FILE")" >/dev/null
  echo "서명 키 생성: $KS"
fi
PASS="$(cat "$KSPASS_FILE")"

mkdir -p out/classes
"$BT/aapt2" compile --dir res -o out/res.zip
"$BT/aapt2" link -I "$PLATFORM" --manifest AndroidManifest.xml -o out/base.apk out/res.zip -A assets \
  --min-sdk-version 26 --target-sdk-version 30 --version-code "$VERSION_CODE" --version-name "$VERSION_NAME"
"$JBIN/javac" -encoding UTF-8 -source 8 -target 8 -Xlint:-options -bootclasspath "$PLATFORM" -d out/classes $(find src -name '*.java')
"$BT/d8.bat" --release --min-api 26 --lib "$PLATFORM" --output out $(find out/classes -name '*.class')
python -I -c "import zipfile,sys; z=zipfile.ZipFile(sys.argv[1],'a'); z.write(sys.argv[2],'classes.dex'); z.close()" out/base.apk out/classes.dex
"$BT/zipalign" -p -f 4 out/base.apk out/aligned.apk
"$BT/apksigner.bat" sign --ks "$KS" --ks-key-alias dronewp --ks-pass "pass:$PASS" --key-pass "pass:$PASS" --out out/dronewp.apk out/aligned.apk
"$BT/apksigner.bat" verify out/dronewp.apk

mkdir -p "$REPO/app"
cp out/dronewp.apk "$REPO/app/dronewp.apk"
ls -l "$REPO/app/dronewp.apk"
