# DJI Fly 미션 KMZ를 조종기의 waypoint 폴더에 "DJI Fly가 읽을 수 있는 권한"으로 넣는 스크립트
#
# 왜 필요한가:
#   조종기 안에서 Total Commander 등으로 Android/data 에 복사하면 파일이 "만든 앱만 읽기"(rwx------)로 생겨서
#   DJI Fly가 읽지 못하고 웨이포인트 목록이 비어 보입니다. (2026-11-30 실기 확인)
#   이 스크립트는 USB(adb)로 복사한 뒤 읽기 권한을 열어 줍니다.
#
# 사용법: 조종기를 USB로 연결(USB 디버깅 켜짐) → upload-kmz.bat 더블클릭
#   -Yes   : 질문 없이 가장 최근 KMZ를 올림 (원본은 지우지 않음)
#   -Index : Download 의 KMZ 목록 중 n번째(최근 순, 1부터)를 올림

param([switch]$Yes, [int]$Index = 0)

$WP = '/sdcard/Android/data/dji.go.v5/files/waypoint'
$DL = '/sdcard/Download'
$UUID = '[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}'

function Stop-WithMessage([string]$msg) {
  Write-Host ''
  Write-Host $msg -ForegroundColor Red
  if (-not $Yes) { Read-Host '엔터를 누르면 닫힙니다' | Out-Null }
  exit 1
}
function Find-Adb {
  $candidates = @(
    'C:\adb\platform-tools\adb.exe',
    (Join-Path $env:LOCALAPPDATA 'Android\Sdk\platform-tools\adb.exe'),
    (Join-Path $PSScriptRoot 'platform-tools\adb.exe')
  )
  foreach ($c in $candidates) { if ($c -and (Test-Path $c)) { return $c } }
  $cmd = Get-Command adb -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  return $null
}
function Invoke-Rc([string]$cmd) {
  $out = & $script:adb shell $cmd 2>&1
  return ($out | ForEach-Object { "$_".TrimEnd("`r") })
}

Write-Host '=== DJI Fly 미션 KMZ 올리기 ===' -ForegroundColor Cyan

$script:adb = Find-Adb
if (-not $adb) { Stop-WithMessage 'adb를 찾지 못했습니다. Android platform-tools를 C:\adb\platform-tools 에 설치하세요.' }

$devices = & $adb devices | Select-String "`tdevice$"
if (-not $devices) {
  Stop-WithMessage "조종기가 연결되지 않았습니다.`n- USB-C 케이블로 연결하고 조종기 화면 잠금을 푸세요`n- 개발자 옵션 > USB 디버깅이 켜져 있는지, '이 컴퓨터 허용'을 눌렀는지 확인하세요"
}

# Download 의 KMZ (최근 순)
$files = @(Invoke-Rc "ls -t $DL/*.kmz 2>/dev/null" | Where-Object { $_ -match $UUID -and $_ -like '*.kmz' })
if (-not $files.Count) { Stop-WithMessage "조종기 Download 폴더에 미션 KMZ가 없습니다. 웹앱에서 'KMZ 만들기'를 먼저 하세요." }

Write-Host ''
Write-Host '조종기 Download 폴더의 KMZ (최근 순):'
for ($i = 0; $i -lt [Math]::Min($files.Count, 5); $i++) {
  Write-Host ("  {0}) {1}" -f ($i + 1), ($files[$i] -replace '^.*/', ''))
}
$pick = 1
if ($Index -gt 0) { $pick = $Index }
elseif (-not $Yes) {
  $ans = Read-Host "올릴 번호 (엔터 = 1)"
  if ($ans -match '^\d+$') { $pick = [int]$ans }
}
if ($pick -lt 1 -or $pick -gt $files.Count) { Stop-WithMessage '번호가 올바르지 않습니다.' }
$src = $files[$pick - 1]
$id = ([regex]::Match(($src -replace '^.*/', ''), $UUID)).Value.ToUpper()

$dir = "$WP/$id"
$dst = "$dir/$id.kmz"
if ((Invoke-Rc "[ -d '$dir' ] && echo ok") -notcontains 'ok') {
  $missions = Invoke-Rc "ls $WP" | Where-Object { $_ -match "^$UUID$" }
  Stop-WithMessage ("이 파일과 같은 이름의 미션 폴더가 없습니다: $id`n조종기에 있는 미션: " + ($missions -join ', ') + "`nDJI Fly에서 더미 미션을 만들고, 그 미션의 KMZ를 템플릿으로 다시 넣으세요.")
}

# DJI Fly가 켜져 있으면 덮어쓴 파일을 다시 덮어쓸 수 있으므로 종료 권장
if (Invoke-Rc 'pidof dji.go.v5') {
  Write-Host ''
  Write-Host 'DJI Fly가 실행 중입니다. 조종기에서 DJI Fly를 완전히 종료(최근 앱에서 밀어서 닫기)하는 것을 권장합니다.' -ForegroundColor Yellow
  if (-not $Yes) { Read-Host '종료했으면 엔터' | Out-Null }
}

# 기존 파일 백업 (읽을 수 있을 때만) → Download/kmz-backup
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
Invoke-Rc "mkdir -p '$DL/kmz-backup' && cp '$dst' '$DL/kmz-backup/$id-$stamp.kmz' 2>/dev/null && echo backup" | Out-Null

# 교체: 지우고 → 복사 → 읽기 권한 열기
$result = Invoke-Rc "rm -f '$dst' && cp '$src' '$dst' && chmod 666 '$dst' && wc -c < '$dst' && wc -c < '$src'"
$sizes = @($result | Where-Object { $_ -match '^\s*\d+\s*$' } | ForEach-Object { [int]$_.Trim() })
if ($sizes.Count -ne 2 -or $sizes[0] -ne $sizes[1]) { Stop-WithMessage ("복사에 실패했습니다:`n" + ($result -join "`n")) }

Write-Host ''
Write-Host ("완료: {0} → 미션 {1} ({2} bytes)" -f ($src -replace '^.*/', ''), $id, $sizes[0]) -ForegroundColor Green
Invoke-Rc "ls -la '$dst'" | ForEach-Object { Write-Host "  $_" }

if (-not $Yes) {
  $del = Read-Host 'Download의 원본 KMZ를 지울까요? 다음에 이름 뒤에 (1)이 붙지 않습니다 (y/N)'
  if ($del -match '^[yY]') { Invoke-Rc "rm -f '$src'" | Out-Null; Write-Host '원본을 지웠습니다.' }
}

Write-Host ''
Write-Host '이제 조종기에서 DJI Fly를 열고 웨이포인트 > 해당 미션을 확인하세요.' -ForegroundColor Cyan
if (-not $Yes) { Read-Host '엔터를 누르면 닫힙니다' | Out-Null }
