# 현장 웨이포인트 (Mavic 4 Pro / DJI Fly용)

현장 지점에 가서 **📍 등록** 버튼을 누르면 웨이포인트가 쌓이고, DJI Fly에 넣을 수 있는 **KMZ(WPML)**를 만들어 줍니다.

두 가지 형태로 씁니다.
- **조종기 앱 "현장 웨이포인트" (권장)**: DJI RC Pro 2에 설치합니다. 등록부터 **DJI Fly 미션에 바로 넣기**까지 조종기 하나로 끝납니다.
- **웹앱**: https://somyun.github.io/drone/ 입니다. 폰이나 PC에서 계획·확인할 때, 또는 PC로 파일을 옮기는 방식에 씁니다.

## 조종기 앱 (android/)

웹앱 화면을 앱 안(assets)에 그대로 내장하고, 웹이 할 수 없는 일만 네이티브(Java)로 처리합니다.

| 기능 | 방법 |
|---|---|
| GPS | 조종기 GNSS(`LocationManager`)에서 직접 받아 화면에 전달 |
| DJI Fly 미션 목록·템플릿 읽기 | 시스템 폴더 선택(SAF)으로 `Android/data/dji.go.v5/files/waypoint` 접근을 한 번 허용 |
| **DJI Fly에 넣기** | 기존 미션 파일을 지우지 않고 `"wt"`로 **내용만 바꿔 씀**. 소유자(DJI Fly)·권한(`rw-rw----`)이 유지되어 DJI Fly가 읽음 |
| 파일 저장 / 선택 | Download 폴더(MediaStore), 시스템 파일 선택 화면 |

- **권한**: 위치, 인터넷(지도 타일), DJI Fly 미션 폴더 접근(처음 한 번). 저장소 전체 접근은 쓰지 않습니다.
- **설치**: 조종기 Firefox로 [`app/dronewp.apk`](app/dronewp.apk)를 받아 설치합니다(Firefox에 "출처를 알 수 없는 앱" 허용). 같은 서명 키로 만든 새 버전은 덮어 설치되고, 데이터는 유지됩니다.
- **빌드**: `bash android/build.sh` (Git Bash). Android Studio의 JBR과 Android SDK(platform 35, build-tools)를 쓰며, Gradle은 필요 없습니다.
  - 서명 키는 저장소 밖 `%USERPROFILE%\.android\dronewp-release.jks`(+ `.pass`)에 있습니다. **잃어버리면 업데이트 설치가 안 되니** 백업해 두세요.
- 조종기 WebView는 Chrome 95라서 `deflate-raw` 압축 해제를 지원하지 않습니다. 그래서 앱이 미션 KMZ를 무압축 zip으로 바꿔서 화면에 넘깁니다.
- 지도 라이브러리(Leaflet 1.9.4)는 `vendor/`에 내장되어 있어, 인터넷이 없어도 현재 위치·등록 지점·경로는 표시됩니다(위성 사진은 인터넷 필요).

### 실기 확인 (2026-12-04, RC Pro 2 / Android 11)

| 쓰는 방법 | 결과 파일 | DJI Fly에서 |
|---|---|---|
| 조종기 파일 관리자(Total Commander)로 새 파일 붙여넣기 | `u0_a99 rwx------` | ❌ 목록이 빔 |
| adb 제자리 덮어쓰기 (`cat > 기존파일`) | inode·`u0_a107 rw-rw----` 유지 | ✅ |
| **앱의 "DJI Fly에 넣기" (SAF `wt`)** | inode·`u0_a107 rw-rw----` 유지 | ✅ |
| PC 탐색기(MTP) 복사 | `u0_a68 rw-rw-r--` | ✅ |

## 화면

페이지 전체는 스크롤되지 않습니다. 웨이포인트 목록, 가이드 단계, 미션 목록만 자기 영역 안에서 스크롤됩니다.
가로가 넓은 화면(조종기 가로, 태블릿, PC)에서는 왼쪽 세로 메뉴와 2단 배치로 바뀝니다.

## 구성

| 파일 | 역할 |
|---|---|
| `index.html`, `css/style.css` | 화면 (등록 / 목록·지도 / 내보내기 / 가이드) |
| `js/app.js` | GPS 측정, 튜토리얼, 실시간 안내, 저장(브라우저 localStorage) |
| `js/wpml.js` | DJI WPML KMZ 생성 (템플릿 KMZ의 웨이포인트만 교체) |
| `js/zip.js` | KMZ(zip) 읽기/쓰기 (외부 라이브러리 없음) |
| `sw.js`, `manifest.webmanifest` | 홈 화면 설치(PWA), 오프라인 사용 |
| `vendor/leaflet/` | 지도 라이브러리 (Leaflet 1.9.4, 내장) |
| `android/` | 조종기 앱 소스(Java 1개 + 매니페스트)와 빌드 스크립트 |
| `app/dronewp.apk` | 빌드된 조종기 앱 |
| `tools/upload-kmz.*` | (PC 방식) USB/adb로 KMZ를 올바른 권한으로 넣는 스크립트 |

## 배포 (HTTPS 필수)

휴대폰 브라우저는 **https:// 주소에서만 GPS를 허용**합니다.

이 저장소는 **GitHub Pages**(main 브랜치 루트)로 배포됩니다: **https://somyun.github.io/drone/**
main에 push하면 1~2분 뒤 자동으로 반영됩니다. 휴대폰에서 예전 화면이 보이면 새로고침을 두 번 하세요(오프라인 캐시 때문).

배포한 주소를 휴대폰에서 열고, 브라우저 메뉴 › **홈 화면에 추가**하면 앱처럼 쓸 수 있습니다.
지도는 인터넷이 필요하지만, 등록·KMZ 생성은 한 번 열어 둔 뒤엔 오프라인에서도 동작합니다.

**연습 모드**: 주소 끝에 `?demo`를 붙이면(예: `https://…/?demo`) 가짜 GPS로 실내에서 사용법을 익힐 수 있습니다.

PC에서 직접 확인할 때 (저장소 폴더에서):
```powershell
python -m http.server 8765
```
(→ http://localhost:8765/?demo)

## DJI Fly에 넣는 원리

DJI Fly에는 공식 **파일 가져오기 기능이 없습니다**. 그래서 커뮤니티에서 쓰는 방법을 그대로 따릅니다.

1. DJI Fly에서 웨이포인트 2개짜리 **더미 미션**을 만들어 저장합니다.
2. 조종기의 `Android/data/dji.go.v5/files/waypoint/<긴 이름>/<긴 이름>.kmz` 파일을 PC로 복사합니다.
3. 이 앱의 **내보내기 › 템플릿 KMZ**에 그 파일을 넣고 **KMZ 만들기**를 누르면 같은 이름의 파일이 만들어집니다.
4. 만든 파일로 원래 파일을 **덮어쓰고** DJI Fly를 다시 실행합니다.

### RC Pro 2 브라우저로 쓰기

DJI RC Pro 2는 안드로이드 11 기기라서 조종기 브라우저로 이 앱을 열 수 있습니다.
기본 파일 탐색기에서는 `Android/data`가 보이지 않으므로, 더미 미션 KMZ를 꺼내 올 때는 **Total Commander**를 씁니다.

> ⛔ **조종기 안에서 `Android/data`로 붙여넣으면 안 됩니다** (2026-11-30 실기 확인).
> Total Commander(시스템 폴더 선택 화면 경유)로 넣은 파일은 `rwx------`(만든 앱만 읽기)로 생겨서,
> DJI Fly가 읽지 못하고 **웨이포인트 목록이 비어 보입니다**.
> PC 탐색기(MTP)로 넣으면 `rw-rw-r--`, adb로 넣고 `chmod 666`을 하면 `rw-rw-rw-`가 되어 정상적으로 읽힙니다.
>
> 그래서 마지막 덮어쓰기는 PC에서 합니다.
> - **`tools/upload-kmz.bat`**: 조종기를 USB로 연결하고 더블클릭합니다. Download의 최근 KMZ를 같은 UUID 미션 폴더에 넣고 권한을 열어 줍니다.
> - **PC 탐색기**: Download에서 미션 폴더로 끌어다 놓아도 됩니다.

- **처음 한 번 설치**: 조종기에 플레이스토어가 없으므로 PC에서 `adb install`로 설치합니다. 공식 배포처인 개발자 F-Droid 저장소 `chrisgch/tca`에서 받으며, 3.62d 기준 최소 안드로이드 2.2입니다.
  - 최신 CX 파일 탐색기는 안드로이드 12L(SDK 32) 이상이 필요해서 설치되지 않습니다.
- **처음 `Android › data`를 열 때**: 시스템 화면에서 “이 폴더 사용 → 허용”을 누릅니다.
- **매번 하는 일**: 조종기로 현장 등록 → KMZ 만들기(`Download`에 저장) → 조종기를 PC에 USB 연결하고 `tools/upload-kmz.bat` 실행 → DJI Fly 재실행

템플릿을 쓰면 기체 정보(`droneEnumValue`)와 WPML 버전을 DJI Fly가 만든 그대로 유지합니다.
자세한 단계는 앱의 **가이드** 탭에 조종기 종류별로 나와 있습니다.

### 실제 DJI Fly(Mavic 4 Pro + RC 2) 파일에서 확인한 형식

생성기(`js/wpml.js`)는 아래 형식에 맞춰 만듭니다.

- 네임스페이스는 `http://www.uav.com/wpmz/1.0.2`, `droneEnumValue`는 `68`
- 미션 폴더 구조: `waypoint/<UUID>/<UUID>.kmz`, `waypoint/<UUID>/image/` (지점 사진 미리보기 + `ShotSnap.json`)
- KMZ 안에는 `wpmz/template.kml`(미션 설정만)과 `wpmz/waylines.wpml`(웨이포인트 전체)이 있음
- 도착 동작: 지점마다 `actionGroup`(`reachPoint`, `parallel`) 하나에 `gimbalRotate` → `hover` → `takePhoto` 순서로 들어감. 지점당 여러 동작이 가능함
- **`actionGroupId`와 `actionId`는 파일 전체에서 겹치면 안 됨** (1부터 증가)
  - 그룹 ID를 지점마다 1, 2로 재사용했더니 DJI Fly에서 웨이포인트 목록이 표시되지 않았음 (2026-11-30 실기 확인)
- 기수 방향: `waypointHeadingMode=smoothTransition` + 지점별 각도(소수 1자리). 이 앱은 그 지점에 **도착할 때의 진행 방향**(이전→현재, 첫 지점은 첫 구간 방향)을 넣음
- 좌표는 소수 9자리, `distance`·`duration`은 정수, KMZ(zip)는 무압축(stored)으로 저장 — 불러오기에 성공한 파일과 같은 형식
- 경로: `toPointAndStopWithContinuityCurvature`(지점마다 정지)

템플릿 없이 만드는 기능도 이 구조를 따라 만들지만, 실험적 기능으로 남겨 두었습니다.

## 높이 기준

- 입력하는 높이는 DJI Fly 기본값과 같은 **이륙 지점 기준(relativeToStartPoint)**입니다.
- **🛫 이륙 지점 기록**을 해 두면 현재 위치와의 지면 고도차를 참고용으로 보여 줍니다. 휴대폰 GPS 고도는 오차가 ±10m 이상이라 참고용으로만 쓰세요.

## 주의 / 첫 비행 전 확인

- 이 방식은 **비공식**입니다. DJI Fly가 업데이트되면 동작이 바뀔 수 있습니다.
- 첫 미션은 **넓고 안전한 곳에서 짧게** 시험하세요. 확인할 것은 다음과 같습니다.
  - 미션 목록에 보이는지, 지점 위치·순서·높이가 맞는지
  - 사진·대기 동작, 짐벌 각도, 기수 방향이 의도대로 실행되는지
  - **녹화 시작/종료**는 실제 DJI Fly 파일에서 아직 형식을 확인하지 못했습니다. 첫 시험 때 꼭 확인하세요.
- 비행금지·제한구역과 국내 고도 제한(150m)을 지키세요. 장애물 회피는 켜 두세요.
