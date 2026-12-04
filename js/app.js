import { parseTemplate, buildKmz, missionStats, distanceM, ACTIONS, DEFAULT_DRONE_ENUM } from './wpml.js';

// ================= 저장소 =================
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { toast('저장 공간이 부족합니다.'); return false; } },
};
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
// ================= 조종기 앱(네이티브) 연동 =================
// 앱 안에서 실행되면 window.NativeApp 이 주입된다. 앱이 보내는 이벤트(fix, gpsError, grant, write)는 __nativeEvent 로 들어온다.
const NATIVE = !!(window.NativeApp && typeof window.NativeApp.isNative === 'function' && window.NativeApp.isNative());
const nativeHandlers = {};
window.__nativeEvent = (type, data) => { try { nativeHandlers[type]?.(data); } catch (e) { console.error(e); } };
if (NATIVE) document.body.classList.add('native');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function defaultSettings() {
  return { speed: 5, finishAction: 'goHome', rcLost: 'goBack', pathMode: 'keep', headingMode: 'path', defaultHeight: 30, defaultGimbal: -30, nextHeight: 30, nextGimbal: -30, nextAction: 'none', hoverSec: 5 };
}
function newMission(name) {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return {
    id: uid(),
    name: name || `미션 ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`,
    createdAt: Date.now(), updatedAt: Date.now(), settings: defaultSettings(), points: [], takeoff: null,
  };
}

const state = {
  missions: LS.get('wp.missions', []),
  currentId: LS.get('wp.current', null),
  template: null, // 파싱된 템플릿
  fix: null, prevFix: null, geoError: null, watching: false,
  measuring: null, // {start, samples, timer}
  map: null, mapLayers: null,
  guide: LS.get('wp.guide', { ctrl: 'app', done: {} }),
  editIndex: -1,
};
if (!state.missions.length) state.missions.push(newMission());
if (!state.missions.find((m) => m.id === state.currentId)) state.currentId = state.missions[0].id;
const M = () => state.missions.find((m) => m.id === state.currentId);
function save() { const m = M(); m.updatedAt = Date.now(); LS.set('wp.missions', state.missions); LS.set('wp.current', state.currentId); }
// 오래된 저장 데이터 보정
state.missions.forEach((m) => { m.settings = { ...defaultSettings(), ...m.settings }; });

// ================= 공통 UI =================
let toastTimer;
function toast(msg, actionLabel, action, ms = 3500) {
  const t = $('#toast');
  t.innerHTML = `<span>${esc(msg)}</span>`;
  if (actionLabel) {
    const b = document.createElement('button');
    b.textContent = actionLabel;
    b.onclick = () => { action(); t.classList.add('hidden'); };
    t.appendChild(b);
  }
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}
const fmtDist = (m) => (m >= 1000 ? (m / 1000).toFixed(2) + 'km' : Math.round(m) + 'm');
const fmtDur = (s) => { s = Math.round(s); return s >= 60 ? `${Math.floor(s / 60)}분 ${s % 60}초` : `${s}초`; };

function switchTab(name) {
  $$('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + name));
  $$('.tabbar button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  window.scrollTo(0, 0);
  renderMinimap();
  if (name === 'list') { renderList(); setTimeout(initMap, 30); }
  if (name === 'export') renderExport();
  if (name === 'guide') renderGuide();
  LS.set('wp.tab', name);
}
$$('.tabbar button').forEach((b) => (b.onclick = () => switchTab(b.dataset.tab)));
document.addEventListener('click', (e) => {
  const g = e.target.closest('[data-goto]');
  if (g) { e.preventDefault(); switchTab(g.dataset.goto); }
  if (e.target.matches('[data-close]') || e.target.classList.contains('sheet')) {
    e.target.closest('.sheet')?.classList.add('hidden');
  }
});

// ================= GPS =================
// 데모 모드(?demo): 실제 GPS 없이 집에서 사용법을 연습할 수 있도록 가짜 위치를 만든다.
const DEMO = new URLSearchParams(location.search).has('demo');
const demo = { lat: 37.566535, lng: 126.977969, alt: 38 };
function startDemoGps() {
  setInterval(() => {
    const j = () => (Math.random() - 0.5) * 0.00002;
    onPos({ coords: { latitude: demo.lat + j(), longitude: demo.lng + j(), accuracy: 2.5 + Math.random() * 2, altitude: demo.alt + Math.random(), altitudeAccuracy: 5, speed: 0, heading: null }, timestamp: Date.now() });
  }, 1000);
}
function demoMove() { // 등록 후 다음 지점으로 약 60~90m 이동
  const a = Math.random() * Math.PI * 2, d = 0.0006 + Math.random() * 0.0003;
  demo.lat += Math.sin(a) * d; demo.lng += Math.cos(a) * d * 1.25; demo.alt += (Math.random() - 0.4) * 6;
}

function startGps() {
  if (DEMO) { startDemoGps(); toast('🧪 데모 모드: 가짜 GPS로 연습 중입니다', null, null, 5000); return; }
  if (NATIVE) {
    // 조종기 GNSS에서 직접 받은 위치
    nativeHandlers.fix = (f) => onPos({ coords: { latitude: f.lat, longitude: f.lng, accuracy: f.acc, altitude: f.alt, altitudeAccuracy: f.altAcc, speed: f.speed, heading: f.heading }, timestamp: f.time });
    nativeHandlers.gpsError = (e) => { state.geoError = e.code === 'denied' ? 'denied' : e.code === 'off' ? 'off' : 'unavailable'; renderGps(); };
    window.NativeApp.startGps();
    state.watching = true;
    return;
  }
  if (!('geolocation' in navigator)) { state.geoError = 'unsupported'; renderGps(); return; }
  if (!window.isSecureContext) { state.geoError = 'insecure'; renderGps(); return; }
  navigator.geolocation.watchPosition(onPos, onGeoErr, { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
  state.watching = true;
}
function onPos(pos) {
  const c = pos.coords;
  const f = { lat: c.latitude, lng: c.longitude, acc: c.accuracy, alt: c.altitude, altAcc: c.altitudeAccuracy, speed: c.speed, heading: c.heading, time: pos.timestamp || Date.now() };
  if ((f.speed === null || Number.isNaN(f.speed)) && state.fix) {
    const dt = (f.time - state.fix.time) / 1000;
    f.speed = dt > 0.5 ? distanceM(state.fix, f) / dt : state.fix.speed;
  }
  state.prevFix = state.fix;
  state.fix = f;
  state.geoError = null;
  if (state.measuring) state.measuring.samples.push(f);
  renderGps();
  updateMeMarker();
  updateMini();
}
function onGeoErr(err) {
  state.geoError = err.code === 1 ? 'denied' : err.code === 3 ? 'timeout' : 'unavailable';
  renderGps();
}
// 위치 신호가 오래되면 상태 갱신
setInterval(renderGps, 2000);

function accLevel(acc) { return acc <= 5 ? 'ok' : acc <= 15 ? 'warn' : 'bad'; }
function isFresh() { return state.fix && Date.now() - state.fix.time < 15000; }
function isMoving() { return state.fix && (state.fix.speed || 0) > 2; }

function setHint(text, level = '') {
  const h = $('#hint');
  h.textContent = text;
  h.className = 'hint ' + level;
}

function renderGps() {
  const f = state.fix, m = M(), n = m.points.length;
  const dot = $('#gpsDot'), btn = $('#registerBtn');
  if (state.geoError && !isFresh()) {
    dot.className = 'dot dot-bad';
    $('#gpsAcc').textContent = '--';
    const msg = {
      unsupported: '이 브라우저는 위치 기능을 지원하지 않습니다.',
      insecure: '⚠️ GPS는 https:// 주소에서만 동작합니다. 앱을 HTTPS로 배포한 주소로 접속하세요.',
      denied: NATIVE
        ? '⛔ 위치 권한이 거부되었습니다. 설정 › 앱 › 현장 웨이포인트 › 권한 › 위치를 “허용”으로 바꾼 뒤 앱을 다시 여세요.'
        : '⛔ 위치 권한이 거부되었습니다. 브라우저 주소창의 자물쇠(또는 설정 › 사이트 권한 › 위치)에서 “허용”으로 바꾼 뒤 새로고침하세요.',
      off: '📴 조종기의 위치(GPS) 기능이 꺼져 있습니다. 화면 위에서 내려 위치를 켜거나 설정 › 위치를 켜 주세요.',
      timeout: 'GPS 응답이 없습니다. 휴대폰의 위치(GPS) 기능이 켜져 있는지 확인하세요.',
      unavailable: '위치를 가져올 수 없습니다. 휴대폰 위치 설정을 “높은 정확도”로 켜 주세요.',
    }[state.geoError];
    $('#gpsSub').textContent = '신호 없음';
    setHint(msg, 'bad');
    btn.disabled = true;
    return;
  }
  if (!f) {
    dot.className = 'dot dot-off';
    $('#gpsSub').textContent = 'GPS 신호 찾는 중…';
    setHint('📡 GPS 신호를 찾는 중입니다. 위치 권한 요청이 뜨면 “허용”을 누르고, 하늘이 트인 곳에서 잠시 기다리세요.');
    btn.disabled = true;
    return;
  }
  const lvl = accLevel(f.acc);
  const fresh = isFresh();
  dot.className = 'dot ' + (fresh ? 'dot-' + lvl : 'dot-off');
  $('#gpsAcc').textContent = '±' + (f.acc < 10 ? f.acc.toFixed(1) : Math.round(f.acc)) + 'm';
  const bar = $('#accBar');
  bar.style.width = Math.max(5, Math.min(100, 100 - (f.acc - 3) * 3.5)) + '%';
  bar.style.background = `var(--${lvl === 'ok' ? 'ok' : lvl === 'warn' ? 'warn' : 'bad'})`;
  const kmh = (f.speed || 0) * 3.6;
  $('#gpsSpeed').textContent = kmh < 1 ? '정지' : Math.round(kmh) + 'km/h';
  const last = m.points[n - 1];
  const dPrev = last ? distanceM(last, f) : null;
  $('#gpsPrev').textContent = dPrev === null ? '-' : fmtDist(dPrev);
  $('#gpsSub').textContent = `${f.lat.toFixed(6)}, ${f.lng.toFixed(6)}` + (fresh ? '' : ' (신호 끊김)');
  btn.disabled = !fresh || !!state.measuring;
  $('#registerSub').textContent = `WP ${n + 1} · 높이 ${$('#heightInput').value}m`;
  renderTerrainHint();
  if (state.measuring) return; // 측정 중에는 측정 안내 유지

  // 실시간 안내 문구
  if (!fresh) return setHint('📡 위치 신호가 끊겼습니다. 실내·지하·터널이라면 밖으로 나오세요.', 'bad');
  if (isMoving()) return setHint(`🚗 이동 중(${Math.round(kmh)}km/h)입니다. 등록할 지점에 정차한 뒤 누르면 정확도가 좋아집니다.`, 'warn');
  if (lvl === 'bad') return setHint(`⚠️ 정확도가 낮습니다(±${Math.round(f.acc)}m). 건물·나무·차량 지붕 아래를 피하고 10~20초 기다려 보세요.`, 'warn');
  if (dPrev !== null && dPrev < 3) return setHint(`↔️ 이전 지점(WP${n})과 ${dPrev.toFixed(1)}m 떨어져 있습니다. 다음 지점으로 이동하세요.`, 'warn');
  if (n === 0) return setHint('✅ 준비 완료! 첫 번째 지점(WP1)에 서서 높이를 확인하고 아래 등록 버튼을 누르세요.', 'ok');
  if (n === 1) return setHint('👍 WP1 등록됨. 다음 지점으로 이동해 WP2를 등록하세요. (최소 2개 필요)', 'ok');
  setHint(`✅ ${n}개 등록됨. 다음 지점에서 계속 등록하거나, 끝났으면 아래 ‘내보내기’ 탭으로 가세요.`, 'ok');
}

function renderTerrainHint() {
  const m = M(), f = state.fix, el = $('#terrainHint');
  if (!m.takeoff) { el.classList.remove('hidden'); el.innerHTML = '💡 높이 기준 = <b>이륙 지점</b>. 이륙할 곳에서 <b>🛫 이륙</b>을 누르면 지면 고도차를 보여줍니다.'; return; }
  if (!f) { el.classList.add('hidden'); return; }
  const d = distanceM(m.takeoff, f);
  let txt = `🛫 이륙 지점에서 ${fmtDist(d)}`;
  if (f.alt !== null && f.alt !== undefined && m.takeoff.alt !== null && m.takeoff.alt !== undefined) {
    const diff = f.alt - m.takeoff.alt;
    const h = Number($('#heightInput').value) || 0;
    const sign = diff >= 0 ? '+' : '';
    txt += ` · 지면 고도차 약 <b>${sign}${Math.round(diff)}m</b> (휴대폰 GPS 고도라 오차 ±10m 이상)`;
    if (Math.abs(diff) >= 5) txt += `<br>→ 이 지점 지면 위 실제 높이 ≈ <b>${Math.round(h - diff)}m</b>`;
    if (h - diff < 15) txt += ' <b style="color:var(--bad)">⚠️ 지면과 너무 가깝습니다</b>';
  } else txt += ' · (이 기기는 고도 정보를 제공하지 않음)';
  if (d > 1500) txt += '<br>⚠️ 이륙 지점에서 멀어 조종기 신호가 약해질 수 있습니다.';
  el.innerHTML = txt;
  el.classList.remove('hidden');
}

// ================= 등록 =================
const heightInput = $('#heightInput');
function setHeight(v) {
  v = Math.max(2, Math.min(500, Math.round(Number(v) || 0)));
  heightInput.value = v;
  M().settings.nextHeight = v; save();
  $$('#heightChips button').forEach((b) => b.classList.toggle('on', Number(b.dataset.h) === v));
  renderGps();
}
$$('.stepper button').forEach((b) => (b.onclick = () => setHeight(Number(heightInput.value) + Number(b.dataset.step))));
$$('#heightChips button').forEach((b) => (b.onclick = () => setHeight(b.dataset.h)));
heightInput.onchange = () => setHeight(heightInput.value);

function setAction(a) {
  M().settings.nextAction = a; save();
  $$('#actionChips button').forEach((b) => b.classList.toggle('on', b.dataset.a === a));
  $('#hoverRow').classList.toggle('hidden', a !== 'hover' && a !== 'hoverPhoto');
}
$$('#actionChips button').forEach((b) => (b.onclick = () => setAction(b.dataset.a)));
$('#gimbalInput').oninput = (e) => { $('#gimbalVal').textContent = e.target.value + '°'; M().settings.nextGimbal = Number(e.target.value); save(); };
$('#hoverInput').onchange = (e) => { M().settings.hoverSec = Math.max(1, Number(e.target.value) || 5); save(); };

$('#registerBtn').onclick = () => {
  if (!isFresh()) return;
  const f = state.fix;
  if (f.acc > 15 && !confirm(`현재 GPS 정확도가 ±${Math.round(f.acc)}m로 낮습니다.\n그래도 등록할까요?\n(취소 후 잠시 기다리면 정확도가 좋아질 수 있습니다)`)) return;
  const precise = $('#preciseChk').checked && !isMoving();
  if (!precise) return addPoint([f], false);
  startMeasuring();
};

function startMeasuring() {
  const DURATION = 5000;
  const btn = $('#registerBtn'), ring = $('#progressRing'), circle = ring.querySelector('circle');
  state.measuring = { start: Date.now(), samples: state.fix ? [state.fix] : [] };
  btn.classList.add('measuring'); btn.disabled = true; ring.classList.remove('hidden');
  setHint('🎯 정밀 측정 중… 휴대폰을 들고 제자리에 가만히 서 있으세요.', '');
  const tick = () => {
    if (!state.measuring) return;
    const t = Date.now() - state.measuring.start;
    circle.style.strokeDashoffset = String(289 * (1 - Math.min(1, t / DURATION)));
    $('#registerText').textContent = `🎯 측정 중 ${Math.ceil((DURATION - t) / 1000)}초`;
    if (t >= DURATION) {
      const samples = state.measuring.samples;
      state.measuring = null;
      btn.classList.remove('measuring'); ring.classList.add('hidden'); circle.style.strokeDashoffset = '289';
      $('#registerText').textContent = '📍 이 위치 등록';
      addPoint(samples.length ? samples : [state.fix], true);
      return;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function averageFix(samples) {
  // 정확도 가중 평균 (w = 1/acc²), 최근 값 위주
  let sw = 0, lat = 0, lng = 0, alt = 0, altW = 0;
  for (const s of samples) {
    const w = 1 / Math.max(1, s.acc) ** 2;
    sw += w; lat += s.lat * w; lng += s.lng * w;
    if (s.alt !== null && s.alt !== undefined) { alt += s.alt * w; altW += w; }
  }
  const best = Math.min(...samples.map((s) => s.acc));
  return { lat: lat / sw, lng: lng / sw, alt: altW ? alt / altW : null, acc: samples.length > 1 ? Math.max(best * 0.8, 1) : best, n: samples.length };
}

function addPoint(samples, precise) {
  const m = M(), s = m.settings;
  const avg = averageFix(samples);
  const p = {
    id: uid(), lat: avg.lat, lng: avg.lng, gpsAlt: avg.alt, accuracy: avg.acc, samples: avg.n, precise,
    height: Number(heightInput.value) || s.defaultHeight,
    gimbal: Number($('#gimbalInput').value),
    action: s.nextAction, hoverSec: s.hoverSec, memo: '', time: Date.now(),
  };
  m.points.push(p);
  save();
  navigator.vibrate?.([60, 40, 60]);
  toast(`WP${m.points.length} 등록 완료 (±${p.accuracy.toFixed(1)}m, 높이 ${p.height}m)`, '메모 추가', () => openEdit(m.points.length - 1), 4000);
  // 녹화 시작 후에는 다음 지점 기본 동작을 '없음'으로
  if (s.nextAction === 'startRecord' || s.nextAction === 'stopRecord') setAction('none');
  if (DEMO) setTimeout(demoMove, 1500);
  renderAll();
}

$('#undoBtn').onclick = () => {
  const m = M();
  const p = m.points.pop();
  if (!p) return;
  save(); renderAll();
  toast(`WP${m.points.length + 1} 삭제됨`, '되돌리기', () => { m.points.push(p); save(); renderAll(); });
};

$('#takeoffBtn').onclick = () => {
  if (!isFresh()) return toast('GPS 신호를 기다린 뒤 눌러 주세요.');
  const m = M(), f = state.fix;
  if (m.takeoff && !confirm('이륙 지점을 현재 위치로 다시 기록할까요?')) return;
  m.takeoff = { lat: f.lat, lng: f.lng, alt: f.alt, acc: f.acc, time: Date.now() };
  save(); renderAll();
  toast('🛫 이륙 지점 기록됨 (높이 계산 참고용, 미션에는 포함되지 않음)');
};

// ================= 목록 / 지도 =================
function renderList() {
  const m = M(), pts = m.points;
  $('#listEmpty').classList.toggle('hidden', pts.length > 0);
  const st = missionStats(m);
  $('#stats').innerHTML = `<div><b>${pts.length}</b><small>웨이포인트</small></div><div><b>${fmtDist(st.dist)}</b><small>총 거리</small></div><div><b>${fmtDur(st.duration)}</b><small>예상 비행(${m.settings.speed}m/s)</small></div>`;
  $('#wpList').innerHTML = pts.map((p, i) => {
    const d = i ? fmtDist(distanceM(pts[i - 1], p)) : '시작';
    const act = (p.action && p.action !== 'none' ? ' · ' + ACTIONS[p.action] + (p.action === 'hover' || p.action === 'hoverPhoto' ? ` ${p.hoverSec}s` : '') : '') +
      (p.heading !== null && p.heading !== undefined ? ` · 기수 ${Math.round(p.heading)}°` : '');
    const g = p.gimbal ?? m.settings.defaultGimbal;
    return `<li><span class="wp-num">${i + 1}</span><div class="wp-body"><b>${p.height}m</b> <small class="muted">짐벌 ${g}°${act}</small>
      <div>${esc(p.memo) || `${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}`} · ${d} · ±${(p.accuracy ?? 0).toFixed(1)}m</div></div>
      <button class="edit" data-i="${i}">편집</button></li>`;
  }).join('');
  $$('#wpList .edit').forEach((b) => (b.onclick = () => openEdit(Number(b.dataset.i))));
  drawMap();
}

function initMap() {
  if (state.map || !window.L || !$('#tab-list').classList.contains('active')) return drawMap();
  const el = $('#map');
  el.innerHTML = '';
  const map = L.map(el, { zoomControl: true });
  const osm = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' });
  const sat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: 'Tiles © Esri' });
  sat.addTo(map);
  L.control.layers({ '위성': sat, '일반 지도': osm }).addTo(map);
  state.map = map;
  state.mapLayers = L.layerGroup().addTo(map);
  map.setView([36.5, 127.8], 7);
  drawMap(true);
}

function drawMap(fit = true) {
  if (!state.map) return;
  const m = M(), pts = m.points, layer = state.mapLayers;
  layer.clearLayers();
  if (pts.length > 1) L.polyline(pts.map((p) => [p.lat, p.lng]), { color: '#facc15', weight: 4, opacity: .9 }).addTo(layer);
  pts.forEach((p, i) => {
    const cls = i === 0 ? 'first' : i === pts.length - 1 ? 'last' : '';
    const mk = L.marker([p.lat, p.lng], {
      draggable: true,
      icon: L.divIcon({ className: '', html: `<div class="wp-marker ${cls}" style="width:28px;height:28px">${i + 1}</div>`, iconSize: [28, 28], iconAnchor: [14, 14] }),
    }).addTo(layer);
    mk.bindTooltip(`WP${i + 1} · ${p.height}m`, { direction: 'top', offset: [0, -14] });
    mk.on('click', () => openEdit(i));
    mk.on('dragend', (e) => {
      const old = { lat: p.lat, lng: p.lng };
      const ll = e.target.getLatLng();
      p.lat = ll.lat; p.lng = ll.lng; save(); renderList();
      toast(`WP${i + 1} 위치를 옮겼습니다 (${fmtDist(distanceM(old, p))})`, '되돌리기', () => { p.lat = old.lat; p.lng = old.lng; save(); renderList(); });
    });
  });
  if (m.takeoff) L.circleMarker([m.takeoff.lat, m.takeoff.lng], { radius: 9, color: '#fff', weight: 2, fillColor: '#16a34a', fillOpacity: 1 }).bindTooltip('이륙 지점').addTo(layer);
  updateMeMarker();
  if (fit) {
    const all = pts.map((p) => [p.lat, p.lng]);
    if (m.takeoff) all.push([m.takeoff.lat, m.takeoff.lng]);
    if (all.length > 1) state.map.fitBounds(all, { padding: [30, 30], maxZoom: 18 });
    else if (all.length === 1) state.map.setView(all[0], 17);
    else if (state.fix) state.map.setView([state.fix.lat, state.fix.lng], 17);
  }
  setTimeout(() => state.map.invalidateSize(), 50);
}
let meMarker;
function updateMeMarker() {
  if (!state.map || !state.fix) return;
  const ll = [state.fix.lat, state.fix.lng];
  if (!meMarker) meMarker = L.marker(ll, { icon: L.divIcon({ className: '', html: '<div class="me-marker"></div>', iconSize: [16, 16], iconAnchor: [8, 8] }), interactive: false, zIndexOffset: 1000 });
  meMarker.setLatLng(ll);
  if (!state.map.hasLayer(meMarker)) meMarker.addTo(state.map);
}

// ---- 등록 탭 미니 지도 (좌측 하단 팝업) ----
const MM_SIZES = [100, 140, 200, 270]; // 한 변(px)
const mm = { pref: LS.get('wp.minimap', { open: true, size: 1 }), map: null, layer: null, me: null, acc: null, follow: true, userMovedAt: 0 };
function mmSave() { LS.set('wp.minimap', mm.pref); }
const LANDSCAPE_MQ = window.matchMedia('(orientation: landscape) and (min-aspect-ratio: 13/10)');
function mmSidePx() {
  const want = MM_SIZES[mm.pref.size] ?? MM_SIZES[1];
  let side = Math.min(want, window.innerHeight * 0.55, window.innerWidth * 0.6);
  // 세로 화면 기본 크기: 등록 버튼 영역 높이에 맞춰 위쪽 내용을 가리지 않게 (+로 키우면 팝업처럼 겹침)
  const wrapH = $('.register-wrap')?.offsetHeight || 0;
  if (!LANDSCAPE_MQ.matches && mm.pref.size <= 1 && wrapH > 60) side = Math.min(side, wrapH);
  return Math.round(side);
}
function renderMinimap() {
  const onReg = $('#tab-register').classList.contains('active');
  const panel = $('#minimap'), fab = $('#mmFab');
  const show = onReg && mm.pref.open;
  panel.classList.toggle('hidden', !show);
  fab.classList.toggle('hidden', !(onReg && !mm.pref.open));
  const side = mmSidePx();
  // 세로 화면: 등록 버튼 왼쪽에 미니 지도 자리 확보 (너무 크게 키우면 팝업처럼 위로 겹침)
  const slot = show ? Math.min(side + 10, Math.round(window.innerWidth * 0.45)) : onReg ? 58 : 0;
  document.documentElement.style.setProperty('--mm-w', slot + 'px');
  if (!show) return;
  panel.style.width = panel.style.height = side + 'px';
  $('#mmSmaller').disabled = mm.pref.size <= 0;
  $('#mmBigger').disabled = mm.pref.size >= MM_SIZES.length - 1 || side < (MM_SIZES[mm.pref.size] ?? 0);
  $('#mmCenter').classList.toggle('on', mm.follow);
  initMini();
  if (mm.map) { mm.map.invalidateSize(); drawMini(); }
}
function initMini() {
  if (mm.map || !window.L) return;
  const el = $('#miniMap');
  el.innerHTML = '';
  mm.map = L.map(el, { zoomControl: false, attributionControl: true, doubleClickZoom: true });
  mm.map.attributionControl.setPrefix(false);
  L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: '© Esri' }).addTo(mm.map);
  mm.layer = L.layerGroup().addTo(mm.map);
  const c = state.fix || M().points[M().points.length - 1] || { lat: 36.5, lng: 127.8 };
  mm.map.setView([c.lat, c.lng], state.fix || M().points.length ? 17 : 7);
  // 사용자가 직접 움직이면 잠시 따라가기 중지 (20초 뒤 또는 ◎로 복귀)
  const userMove = (e) => { if (e.originalEvent || e.type === 'dragstart') { mm.follow = false; mm.userMovedAt = Date.now(); $('#mmCenter').classList.remove('on'); } };
  mm.map.on('dragstart', userMove);
  mm.map.on('zoomstart', userMove);
}
function drawMini() {
  if (!mm.map) return;
  const m = M(), pts = m.points;
  mm.layer.clearLayers();
  if (pts.length > 1) L.polyline(pts.map((p) => [p.lat, p.lng]), { color: '#facc15', weight: 3, opacity: .95 }).addTo(mm.layer);
  pts.forEach((p, i) => {
    L.marker([p.lat, p.lng], {
      interactive: false,
      icon: L.divIcon({ className: '', html: `<div class="mini-wp ${i === pts.length - 1 ? 'last' : ''}">${i + 1}</div>`, iconSize: [18, 18], iconAnchor: [9, 9] }),
    }).addTo(mm.layer);
  });
  if (m.takeoff) L.circleMarker([m.takeoff.lat, m.takeoff.lng], { radius: 6, color: '#fff', weight: 2, fillColor: '#16a34a', fillOpacity: 1, interactive: false }).addTo(mm.layer);
  updateMini();
}
function updateMini() {
  if (!mm.map || $('#minimap').classList.contains('hidden')) return;
  const f = state.fix, pts = M().points, last = pts[pts.length - 1];
  if (f) {
    const ll = [f.lat, f.lng];
    if (!mm.me) {
      mm.acc = L.circle(ll, { radius: f.acc, color: '#38bdf8', weight: 1, fillColor: '#38bdf8', fillOpacity: .15, interactive: false }).addTo(mm.map);
      mm.me = L.marker(ll, { interactive: false, zIndexOffset: 1000, icon: L.divIcon({ className: '', html: '<div class="me-marker"></div>', iconSize: [16, 16], iconAnchor: [8, 8] }) }).addTo(mm.map);
    }
    mm.me.setLatLng(ll); mm.acc.setLatLng(ll).setRadius(Math.min(f.acc, 200));
    if (!mm.follow && Date.now() - mm.userMovedAt > 20000) { mm.follow = true; $('#mmCenter').classList.add('on'); }
    if (mm.follow) {
      // 첫 위치를 받으면 현장 단위로 확대, 이후에는 확대 수준을 유지한 채 따라감
      if (mm.map.getZoom() < 15) mm.map.setView(ll, 17, { animate: false });
      else mm.map.panTo(ll, { animate: false });
    }
  }
  const dPrev = f && last ? ` · 이전 ${fmtDist(distanceM(last, f))}` : '';
  $('#mmInfo').textContent = `${pts.length ? `WP ${pts.length}개` : '등록 전'}${dPrev}`;
}
function mmResize(delta) {
  mm.pref.size = Math.max(0, Math.min(MM_SIZES.length - 1, mm.pref.size + delta));
  mmSave(); renderMinimap();
  if (mm.follow && state.fix) mm.map?.panTo([state.fix.lat, state.fix.lng], { animate: false });
}
$('#mmSmaller').onclick = () => mmResize(-1);
$('#mmBigger').onclick = () => mmResize(1);
$('#mmCenter').onclick = () => {
  mm.follow = true; $('#mmCenter').classList.add('on');
  if (state.fix && mm.map) mm.map.setView([state.fix.lat, state.fix.lng], Math.max(mm.map.getZoom(), 17));
};
$('#mmClose').onclick = () => { mm.pref.open = false; mmSave(); renderMinimap(); };
$('#mmFab').onclick = () => { mm.pref.open = true; mmSave(); renderMinimap(); };

// 화면 회전·크기 변경 대응 (가로모드 전환 포함)
function onLayoutChange() {
  // 실제 보이는 높이(모바일 브라우저 주소창 제외)에 화면을 맞춤 → 페이지 스크롤 없음
  document.documentElement.style.setProperty('--app-h', window.innerHeight + 'px');
  document.documentElement.style.setProperty('--topbar-h', $('.topbar').offsetHeight + 'px');
  renderMinimap();
  if (state.map) setTimeout(() => state.map.invalidateSize(), 60);
}
window.addEventListener('resize', onLayoutChange);
// 가로모드에서 등록 버튼이 안내 문구 바로 아래에 고정되도록 안내 높이를 CSS 변수로 전달
if ('ResizeObserver' in window) {
  new ResizeObserver(([e]) => document.documentElement.style.setProperty('--hint-h', Math.round(e.target.offsetHeight) + 'px')).observe($('#hint'));
}
window.addEventListener('orientationchange', () => setTimeout(onLayoutChange, 200));

// ---- 편집 시트 ----
function openEdit(i) {
  const m = M(), p = m.points[i];
  if (!p) return;
  state.editIndex = i;
  $('#editTitle').textContent = `WP${i + 1} 편집`;
  $('#eHeight').value = p.height;
  $('#eGimbal').value = p.gimbal ?? '';
  $('#eAction').value = p.action || 'none';
  $('#eHover').value = p.hoverSec || 5;
  $('#eMemo').value = p.memo || '';
  $('#eHeading').value = p.heading ?? '';
  $('#eInfo').textContent = `${p.lat.toFixed(7)}, ${p.lng.toFixed(7)} · 정확도 ±${(p.accuracy ?? 0).toFixed(1)}m${p.precise ? ` (정밀 ${p.samples}회 평균)` : ''} · ${new Date(p.time).toLocaleString('ko-KR')}`;
  $('#eUp').disabled = i === 0;
  $('#eDown').disabled = i === m.points.length - 1;
  $('#editSheet').classList.remove('hidden');
}
$('#eSave').onclick = () => {
  const p = M().points[state.editIndex];
  const h = Number($('#eHeight').value);
  if (!(h >= 2 && h <= 500)) return toast('높이는 2~500m 사이로 입력하세요.');
  p.height = Math.round(h * 10) / 10;
  const g = $('#eGimbal').value;
  p.gimbal = g === '' ? null : Math.max(-90, Math.min(0, Number(g)));
  p.action = $('#eAction').value;
  p.hoverSec = Math.max(1, Number($('#eHover').value) || 5);
  p.memo = $('#eMemo').value.trim();
  const hd = $('#eHeading').value;
  p.heading = hd === '' ? null : ((((Number(hd) + 180) % 360) + 360) % 360) - 180; // -180~180
  save(); $('#editSheet').classList.add('hidden'); renderAll();
};
function movePoint(dir) {
  const pts = M().points, i = state.editIndex, j = i + dir;
  if (j < 0 || j >= pts.length) return;
  [pts[i], pts[j]] = [pts[j], pts[i]];
  save(); renderAll(); openEdit(j);
}
$('#eUp').onclick = () => movePoint(-1);
$('#eDown').onclick = () => movePoint(1);
$('#eDelete').onclick = () => {
  const m = M(), i = state.editIndex;
  const [p] = m.points.splice(i, 1);
  save(); $('#editSheet').classList.add('hidden'); renderAll();
  toast(`WP${i + 1} 삭제됨`, '되돌리기', () => { m.points.splice(i, 0, p); save(); renderAll(); });
};

// ================= 미션 관리 =================
$('#missionBtn').onclick = () => { renderMissionList(); $('#sheet').classList.remove('hidden'); };
function renderMissionList() {
  $('#missionList').innerHTML = state.missions.slice().sort((a, b) => b.updatedAt - a.updatedAt).map((m) =>
    `<li data-id="${m.id}" class="${m.id === state.currentId ? 'on' : ''}"><span>${esc(m.name)}</span><small>${m.points.length}개 · ${new Date(m.updatedAt).toLocaleDateString('ko-KR')}</small></li>`).join('');
  $$('#missionList li').forEach((li) => (li.onclick = () => { state.currentId = li.dataset.id; save(); loadMissionUI(); $('#sheet').classList.add('hidden'); }));
}
$('#newMissionBtn').onclick = () => {
  const name = prompt('새 미션 이름', newMission().name);
  if (name === null) return;
  const m = newMission(name.trim() || undefined);
  const cur = M();
  if (cur) m.settings = { ...cur.settings }; // 이전 설정 이어받기
  state.missions.push(m); state.currentId = m.id; save(); loadMissionUI(); $('#sheet').classList.add('hidden');
  toast('새 미션을 만들었습니다.');
};
$('#renameMissionBtn').onclick = () => {
  const m = M(); const name = prompt('미션 이름', m.name);
  if (name && name.trim()) { m.name = name.trim(); save(); renderMissionList(); loadMissionUI(); }
};
$('#deleteMissionBtn').onclick = () => {
  const m = M();
  if (!confirm(`“${m.name}” (${m.points.length}개 지점)을 삭제할까요? 되돌릴 수 없습니다.`)) return;
  state.missions = state.missions.filter((x) => x.id !== m.id);
  if (!state.missions.length) state.missions.push(newMission());
  state.currentId = state.missions[0].id; save(); renderMissionList(); loadMissionUI();
};

// ================= 내보내기 =================
const settingInputs = { setSpeed: 'speed', setFinish: 'finishAction', setRcLost: 'rcLost', setPath: 'pathMode', setHeading: 'headingMode', setDefH: 'defaultHeight', setDefG: 'defaultGimbal' };
Object.entries(settingInputs).forEach(([id, key]) => {
  $('#' + id).onchange = (e) => {
    const v = e.target.type === 'number' ? Number(e.target.value) : e.target.value;
    M().settings[key] = v; save(); renderExport();
    if (key === 'defaultHeight') toast('기본 높이는 새로 등록하는 지점에 적용됩니다.');
  };
});

function renderExport() {
  if (NATIVE) refreshNative();
  const m = M(), s = m.settings;
  Object.entries(settingInputs).forEach(([id, key]) => { $('#' + id).value = s[key]; });
  // 미션 설정 요약 (설정 자체는 '⚙ 바꾸기' 팝업에서)
  const optText = (id) => { const o = $('#' + id).selectedOptions[0]; return o ? o.textContent.replace(/\s*\(.*\)$/, '') : '-'; };
  $('#setSummary').textContent = `${s.speed}m/s · 완료 ${optText('setFinish')} · 끊김 ${optText('setRcLost')} · ${optText('setPath')} · 기본 ${s.defaultHeight}m/${s.defaultGimbal}°`;
  const tpl = state.template;
  $('#tplBadge').textContent = tpl ? '준비됨' : '없음';
  $('#tplBadge').className = 'badge' + (tpl ? ' ok' : '');
  const info = $('#tplInfo');
  if (tpl) {
    const i = tpl.info;
    info.innerHTML = `📄 <b>${esc(tpl.filename)}</b><br>WPML ${esc(i.wpmlVersion)} · 기체 코드 ${esc(i.droneEnum ?? '없음')}${i.droneSubEnum ? '-' + esc(i.droneSubEnum) : ''} · 원래 웨이포인트 ${i.placemarks}개 · 높이 기준 ${esc(i.heightMode || '-')}<br><button class="ghost" id="tplClear" style="margin-top:6px">템플릿 지우기</button>`;
    info.classList.remove('hidden');
    $('#tplClear').onclick = () => { state.template = null; localStorage.removeItem('wp.template'); renderExport(); };
  } else info.classList.add('hidden');

  // 검사
  const checks = [];
  const pts = m.points;
  checks.push(pts.length >= 2 ? ['ok', `웨이포인트 ${pts.length}개`] : ['bad', `웨이포인트가 ${pts.length}개입니다. 최소 2개 필요합니다.`]);
  if (NATIVE) {
    const sel = $('#nMission')?.value;
    checks.push(sel ? ['ok', `덮어쓸 미션: ${sel.slice(0, 8)}… (이 미션을 템플릿으로 사용)`] : ['warn', 'DJI Fly에서 더미 미션을 만들고 ②에서 고르세요.']);
  } else checks.push(tpl ? ['ok', '템플릿 사용 (DJI Fly 형식 유지, 파일 이름 자동 일치)'] : ['warn', '템플릿 없음 → 실험적 생성. 가능하면 템플릿을 넣으세요.']);
  if (tpl && tpl.info.droneEnum && tpl.info.droneEnum !== DEFAULT_DRONE_ENUM) checks.push(['warn', `템플릿 기체 코드가 ${tpl.info.droneEnum}입니다 (Mavic 4 Pro 확인값 ${DEFAULT_DRONE_ENUM}). 다른 기체로 만든 미션이 아닌지 확인하세요.`]);
  if (tpl && tpl.info.heightMode && tpl.info.heightMode !== 'relativeToStartPoint') checks.push(['warn', `템플릿 높이 기준이 '${tpl.info.heightMode}'입니다. 이 앱의 높이는 이륙 지점 기준입니다.`]);
  const low = pts.filter((p) => p.height < 10).length;
  if (low) checks.push(['warn', `높이 10m 미만 지점 ${low}개 — 장애물 충돌 주의`]);
  const high = pts.filter((p) => p.height > 150).length;
  if (high) checks.push(['warn', `높이 150m 초과 지점 ${high}개 — 국내 비행고도 제한(150m) 초과, 승인 필요`]);
  const bad = pts.filter((p) => (p.accuracy ?? 0) > 15).length;
  if (bad) checks.push(['warn', `GPS 정확도 낮은 지점 ${bad}개 — 목록 탭 지도에서 위치를 확인·드래그 보정하세요`]);
  const st = missionStats(m);
  if (pts.length >= 2) checks.push(['ok', `총 ${fmtDist(st.dist)}, 예상 ${fmtDur(st.duration)}, 최고 ${st.maxH}m`]);
  if (st.duration > 25 * 60) checks.push(['warn', '예상 비행 시간이 25분을 넘습니다. 배터리 잔량을 고려해 미션을 나누세요.']);
  $('#checks').innerHTML = checks.map(([c, t]) => `<li class="${c}">${esc(t)}</li>`).join('');
  $('#buildBtn').disabled = pts.length < 2;
}

function b64FromBuf(buf) {
  const u8 = new Uint8Array(buf); let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}
function bufFromB64(b64) { const s = atob(b64); const u8 = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i); return u8.buffer; }

$('#tplInput').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const buf = await file.arrayBuffer();
    state.template = await parseTemplate(buf, file.name);
    if ($('#tplRemember').checked) LS.set('wp.template', { filename: file.name, b64: b64FromBuf(buf) });
    toast('템플릿을 읽었습니다: ' + file.name);
    markGuide('tpl');
  } catch (err) {
    alert('템플릿을 읽지 못했습니다.\n' + err.message);
  }
  renderExport();
};
async function loadSavedTemplate() {
  const t = LS.get('wp.template', null);
  if (!t) return;
  try { state.template = await parseTemplate(bufFromB64(t.b64), t.filename); } catch { localStorage.removeItem('wp.template'); }
}

async function blobToB64(blob) { return b64FromBuf(await blob.arrayBuffer()); }
function download(blob, filename) {
  if (NATIVE) { // 앱에서는 Download 폴더에 직접 저장
    blobToB64(blob).then((b64) => toast(window.NativeApp.saveFile(filename, b64, blob.type || 'application/octet-stream'), null, null, 5000));
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
async function shareFile(blob, filename, title) {
  if (NATIVE) { download(blob, filename); return true; }
  const file = new File([blob], filename, { type: blob.type || 'application/octet-stream' });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title }); return true; } catch (e) { if (e.name === 'AbortError') return true; }
  }
  return false;
}

$('#buildBtn').onclick = async () => {
  const m = M();
  const btn = $('#buildBtn');
  btn.disabled = true; btn.textContent = '만드는 중…';
  try {
    const mission = { ...m, settings: { ...m.settings, pathMode: m.settings.pathMode === 'keep' ? null : m.settings.pathMode } };
    const outName = $('#outName').value.trim();
    const res = await buildKmz(mission, state.template, { droneEnum: $('#droneEnum').value.trim() || DEFAULT_DRONE_ENUM });
    let filename = res.filename;
    if (!state.template && outName) filename = /\.kmz$/i.test(outName) ? outName : outName + '.kmz';
    state.lastBuild = { blob: res.blob, filename };
    download(res.blob, filename);
    const box = $('#buildResult');
    box.innerHTML = `✅ <b>KMZ 생성 완료</b><br>파일 이름: <code>${esc(filename)}</code> (${(res.blob.size / 1024).toFixed(1)}KB)<br>
      이 파일을 조종기의 <b>같은 이름 파일이 있는 waypoint 폴더</b>에 덮어쓰세요. 다운로드 폴더에 같은 이름이 있으면 브라우저가 “(1)”을 붙이니 이름을 꼭 확인하세요.
      <div class="row-btns"><button class="ghost" id="shareKmz">📤 공유(카톡/메일/드라이브)</button><button class="ghost" data-goto="guide">🧭 다음 단계 안내</button></div>`;
    box.classList.remove('hidden');
    $('#shareKmz').onclick = async () => { if (!(await shareFile(res.blob, filename, filename))) toast('이 브라우저는 파일 공유를 지원하지 않습니다. 다운로드된 파일을 사용하세요.'); };
    markGuide('build');
  } catch (err) {
    alert('KMZ 생성 실패\n' + err.message);
  } finally {
    btn.disabled = false; btn.textContent = '📦 KMZ 만들기';
  }
};

$('#openSettings').onclick = () => { renderExport(); $('#setSheet').classList.remove('hidden'); };

// ---- 조종기 앱: DJI Fly 미션에 바로 넣기 ----
function refreshNative() {
  const granted = window.NativeApp.hasGrant();
  $('#nGrant').innerHTML = granted ? '✅ DJI Fly 미션 폴더 접근 허용됨' : '⚠️ 처음 한 번, 아래 버튼으로 DJI Fly 미션 폴더(waypoint) 접근을 허용하세요.';
  $('#nGrantBtn').classList.toggle('hidden', granted);
  $('#nPick').classList.toggle('hidden', !granted);
  $('#nRefresh').classList.toggle('hidden', !granted);
  $('#nPutBtn').disabled = !granted;
  if (!granted) return;
  let list = [];
  try { list = JSON.parse(window.NativeApp.listMissions()); } catch { list = []; }
  const sel = $('#nMission');
  const keep = sel.value || LS.get('wp.nativeMission', '');
  const pad = (n) => String(n).padStart(2, '0');
  const label = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  sel.innerHTML = list.length
    ? list.map((x, i) => `<option value="${x.id}">${i === 0 ? '🆕 ' : ''}${x.id.slice(0, 8)}… · ${label(x.modified)}</option>`).join('')
    : '<option value="">(DJI Fly 미션 없음 — DJI Fly에서 더미 미션을 먼저 만드세요)</option>';
  if (list.some((x) => x.id === keep)) sel.value = keep;
  $('#nPutBtn').disabled = !list.length;
}
if (NATIVE) {
  $('#nGrantBtn').onclick = () => window.NativeApp.requestGrant();
  $('#nRefresh').onclick = () => { refreshNative(); toast('미션 목록을 새로 읽었습니다'); };
  $('#nOpenFly').onclick = () => window.NativeApp.openDjiFly();
  $('#nMission').onchange = (e) => { LS.set('wp.nativeMission', e.target.value); renderExport(); };
  nativeHandlers.grant = (r) => {
    if (r.ok) { toast(`폴더 접근 허용 완료 · 미션 ${r.missions}개`); markGuide('app-grant'); }
    else if (r.message) toast(r.message, null, null, 6000);
    renderExport();
  };
  $('#nPutBtn').onclick = async () => {
    const m = M(), id = $('#nMission').value;
    if (m.points.length < 2) return toast('웨이포인트가 2개 이상 필요합니다.');
    if (!id) return toast('덮어쓸 미션을 고르세요.');
    const btn = $('#nPutBtn');
    btn.disabled = true; btn.textContent = '만드는 중…';
    try {
      const tplB64 = window.NativeApp.readMission(id);
      if (!tplB64) throw new Error('미션 파일을 읽지 못했습니다. 미션 목록을 새로고침하거나 폴더 접근을 다시 허용하세요.');
      const tpl = await parseTemplate(bufFromB64(tplB64), id + '.kmz');
      const mission = { ...m, settings: { ...m.settings, pathMode: m.settings.pathMode === 'keep' ? null : m.settings.pathMode } };
      const res = await buildKmz(mission, tpl);
      window.NativeApp.writeMission(id, await blobToB64(res.blob)); // 앱이 확인 창을 띄운 뒤 제자리 덮어쓰기
    } catch (err) {
      nativeHandlers.write({ ok: false, message: '넣기 실패: ' + err.message });
    }
  };
  nativeHandlers.write = (r) => {
    const btn = $('#nPutBtn');
    btn.disabled = false; btn.textContent = '🚁 DJI Fly에 넣기';
    const box = $('#nResult');
    if (r.cancelled) { box.classList.add('hidden'); return; }
    box.classList.remove('hidden');
    if (r.ok) {
      box.style.background = ''; box.style.color = '';
      box.innerHTML = `✅ <b>DJI Fly 미션에 넣었습니다</b><br>미션 <code>${esc(r.id)}</code> · 웨이포인트 ${r.waypoints}개<br>
        이제 DJI Fly를 <b>완전히 종료</b>(최근 앱에서 밀어서 닫기)한 뒤 다시 열고, 웨이포인트 › 미션 목록에서 확인하세요.
        <div class="row-btns"><button class="primary" id="nFlyNow">🚁 DJI Fly 열기</button></div>`;
      $('#nFlyNow').onclick = () => window.NativeApp.openDjiFly();
      markGuide('app-put');
      navigator.vibrate?.([80, 60, 80]);
    } else {
      box.style.background = '#fee2e2'; box.style.color = '#7f1d1d';
      box.innerHTML = `❌ ${esc(r.message || '넣기 실패')}`;
    }
  };
}

$('#exportJsonBtn').onclick = async () => {
  const m = M();
  const blob = new Blob([JSON.stringify({ app: 'field-waypoint', version: 1, mission: m }, null, 1)], { type: 'application/json' });
  const name = `${m.name.replace(/[\\/:*?"<>|]/g, '_')}.json`;
  if (!(await shareFile(blob, name, m.name))) download(blob, name);
};
$('#importJson').onchange = async (e) => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    const m = data.mission || data;
    if (!Array.isArray(m.points)) throw new Error('미션 형식이 아닙니다.');
    m.id = uid(); m.settings = { ...defaultSettings(), ...m.settings }; m.updatedAt = Date.now();
    if (state.missions.some((x) => x.name === m.name)) m.name += ' (가져옴)';
    state.missions.push(m); state.currentId = m.id; save(); loadMissionUI(); switchTab('export');
    toast(`“${m.name}” 불러옴 (${m.points.length}개 지점)`);
  } catch (err) { alert('불러오기 실패: ' + err.message); }
};

// ================= 가이드 =================
const P = (...parts) => `<div class="path">${parts.map((p) => `<span>${p}</span>`).join('<i>›</i>')}</div>`;
function guideSteps(ctrl) {
  const field = {
    id: 'field', where: '스마트폰 · 현장', title: '현장에서 웨이포인트 등록',
    body: `<ol><li>이 앱의 <b>등록</b> 탭에서 이륙할 곳에 서서 <b>🛫 이륙 지점 기록</b>(선택)</li>
      <li>지점마다 이동 → GPS가 <b style="color:var(--ok)">초록</b>이 될 때까지 대기 → 높이 확인 → <b>📍 이 위치 등록</b></li>
      <li>차량이면 <b>정차 후</b> 등록. 최소 2개 이상.</li></ol>`,
    action: ['등록 탭으로', 'register'],
  };
  const dummy = {
    id: 'dummy', where: ctrl === 'rc' ? '조종기' : '휴대폰 DJI Fly', title: 'DJI Fly에서 더미 미션 만들기',
    body: `<ol><li>DJI Fly 실행 → 카메라 화면 왼쪽의 <b>웨이포인트 아이콘</b> 탭 (기체 연결 없이도 가능)</li>
      <li>지도에서 아무 곳이나 <b>웨이포인트 2개</b> 찍기</li>
      <li><b>저장 후 종료</b> → 미션 목록에서 이름 확인(예: 날짜/시간)</li></ol>
      <div class="tip">💡 한 번 만든 더미 미션을 ‘슬롯’처럼 계속 덮어써도 됩니다. 미션을 여러 개 보관하려면 매번 새 더미를 만드세요.<br>
      기체를 날려서 지점을 찍으면 미션 폴더 안 <b>image</b> 폴더에 지점 사진 미리보기가 생깁니다. 덮어쓴 뒤에도 옛 사진이 미리보기로 남을 수 있지만 비행 경로와는 무관합니다.</div>`,
  };
  const findPath = {
    rc: {
      id: 'copy', where: 'PC', title: '조종기를 PC에 연결해 더미 파일 찾기',
      body: `<ol><li>조종기를 켜고 <b>USB-C 케이블</b>로 PC에 연결 (충전 전용 케이블은 안 됨)</li>
        <li>조종기 화면에 USB 알림이 뜨면 <b>파일 전송</b> 선택</li>
        <li>PC 파일 탐색기에서 이동:</li></ol>
        ${P('내 PC', 'DJI RC PRO 2 (조종기 이름)', '내부 저장소', 'Android', 'data', 'dji.go.v5', 'files', 'waypoint')}
        <ol start="4"><li>보기를 <b>자세히</b>로 바꾸고 <b>수정한 날짜</b>로 정렬 → <b>가장 최근 폴더</b> 열기<br>
        <small class="muted">(예: 1A2B3C4D-…처럼 긴 이름 — 폴더 안에 같은 이름의 .kmz와 image 폴더가 있음)</small></li>
        <li>안에 있는 <b>.kmz 파일</b>(폴더와 같은 긴 이름)을 PC 바탕화면으로 <b>복사</b></li></ol>
        <div class="tip">💡 조종기가 PC에 안 보이면: 다른 USB 케이블/포트 사용, 조종기 화면 잠금 해제, Windows에서 ‘휴대용 장치’ 항목 확인.</div>`,
    },
    ios: {
      id: 'copy', where: 'iPhone / PC', title: 'DJI Fly 미션 파일 찾기',
      body: `<ol><li><b>iPhone 파일 앱</b> › 나의 iPhone에 <b>DJI Fly</b> 폴더가 보이면 바로 사용:</li></ol>
        ${P('나의 iPhone', 'DJI Fly', 'wayline_mission')}
        <ol start="2"><li>보이지 않으면 PC 연결: Windows는 <b>Apple 기기(Apple Devices)</b> 앱 › 파일, Mac은 <b>Finder</b> › iPhone › 파일 › DJI Fly</li>
        <li><b>가장 최근 폴더</b> 안의 <b>.kmz 파일</b>을 복사 (iPhone 안에서 하면 ‘다운로드’ 폴더 등에 복사)</li></ol>`,
    },
    android: {
      id: 'copy', where: 'PC', title: '휴대폰을 PC에 연결해 더미 파일 찾기',
      body: `<ol><li>Android 11 이상은 휴대폰 파일 앱에서 Android/data 접근이 막혀 있어 <b>PC 연결</b>을 권장합니다.</li>
        <li>USB 연결 → 휴대폰 알림에서 <b>파일 전송</b> 선택 → PC 탐색기:</li></ol>
        ${P('내 PC', '휴대폰', '내장 메모리', 'Android', 'data', 'dji.go.v5', 'files', 'waypoint')}
        <ol start="3"><li><b>수정한 날짜</b> 정렬 → 가장 최근 폴더의 <b>.kmz</b> 복사</li></ol>`,
    },
  }[ctrl];
  const tpl = {
    id: 'tpl', where: 'PC 또는 폰', title: '템플릿 넣기',
    body: `<ol><li>이 앱을 PC 브라우저(또는 폰)에서 열고 <b>내보내기</b> 탭 → <b>📂 템플릿 KMZ 선택</b> → 방금 복사한 파일</li>
      <li><b>현장 미션이 폰에만 있다면</b>: 폰 화면 위쪽 <b>미션 메뉴(▾)</b> › <b>미션 파일(.json) 저장/공유</b> → 카톡 ‘나에게 보내기’ 등으로 PC에 전달 → PC에서 <b>미션 파일 불러오기</b></li>
      <li>또는 반대로 템플릿 파일을 폰으로 보내 폰에서 바로 만들어도 됩니다. 한 번 넣은 템플릿은 저장되어 다음부터 생략 가능.</li></ol>`,
    action: ['내보내기 탭으로', 'export'],
  };
  const build = {
    id: 'build', where: 'PC 또는 폰', title: 'KMZ 만들기',
    body: `<ol><li>미션 설정(속도·완료 동작)을 확인하고 <b>📦 KMZ 만들기</b></li>
      <li>템플릿과 <b>같은 파일 이름</b>으로 다운로드됩니다. 이름 뒤에 “(1)” 등이 붙었다면 지워서 원래 이름과 똑같이 만드세요.</li></ol>`,
    action: ['내보내기 탭으로', 'export'],
  };
  const replace = {
    id: 'replace', where: ctrl === 'ios' ? 'iPhone / PC' : 'PC', title: '같은 폴더에 덮어쓰기',
    body: `<ol><li>만든 KMZ를 3단계에서 연 <b>그 폴더</b>에 붙여넣기</li>
      <li>“파일 바꾸기(덮어쓰기)” 선택</li>
      <li>폴더 안에 kmz가 <b>하나만</b> 있고 이름이 원래와 같은지 확인</li></ol>
      <div class="tip">⚠️ 다른 폴더(다른 미션)에 넣으면 목록에 안 나타나거나 엉뚱한 미션이 바뀝니다.</div>`,
  };
  const fly = {
    id: 'fly', where: ctrl === 'rc' ? '조종기' : '휴대폰', title: 'DJI Fly에서 확인 후 비행',
    body: `<ol><li>DJI Fly를 <b>완전히 종료</b>(최근 앱에서 밀어서 닫기) 후 다시 실행</li>
      <li>웨이포인트 › 미션 목록에서 해당 미션 열기</li>
      <li>지도에서 <b>지점 위치·순서·높이</b>를 하나씩 확인 (높이는 이륙 지점 기준)</li>
      <li>기체 연결 → 이륙 지점이 계획과 같은지 확인 → 미션 시작</li></ol>
      <div class="tip">✈️ 첫 비행은 낮은 속도로, 장애물 회피 켜고, 눈으로 기체를 보면서 진행하세요. 비행금지·제한구역과 고도 제한(150m)을 확인하세요.</div>`,
  };
  if (ctrl === 'solo') return soloSteps(dummy, fly);
  if (ctrl === 'app') return appSteps(dummy, fly);
  return [field, dummy, findPath, tpl, build, replace, fly];
}

// 조종기 앱(권장): 등록부터 DJI Fly 넣기까지 조종기 하나로
function appSteps(dummy, fly) {
  const steps = [];
  if (!NATIVE) {
    steps.push({
      id: 'app-install', where: '조종기 · 처음 한 번', title: '조종기에 "현장 웨이포인트" 앱 설치',
      body: `<ol><li>조종기 <b>Firefox</b>로 이 사이트를 열고 아래 버튼으로 APK 받기</li></ol>
        <a class="primary" style="display:block;text-align:center;text-decoration:none;margin:6px 0" href="app/dronewp.apk" download>⬇ 앱(APK) 받기</a>
        <ol start="2"><li>다운로드 완료 → 열기 → “출처를 알 수 없는 앱 설치”를 Firefox에 <b>허용</b> → 설치</li>
        <li>앱 목록에서 <b>현장 웨이포인트</b> 실행 → <b>위치 권한 허용</b></li></ol>
        <div class="tip">💡 웹(Firefox)에 저장된 미션은 앱으로 자동으로 옮겨지지 않습니다. 웹 화면 위쪽 <b>미션 메뉴(▾) › 미션 파일(.json) 저장</b> → 앱의 같은 메뉴 › <b>미션 파일 불러오기</b>로 옮기세요.</div>`,
    });
  }
  steps.push({
    id: 'app-grant', where: '앱 · 처음 한 번', title: 'DJI Fly 미션 폴더 접근 허용',
    body: `<ol><li>앱 <b>내보내기</b> 탭 › <b>📂 DJI Fly 미션 폴더 접근 허용</b></li>
      <li>열린 화면 위쪽 이름이 <b>waypoint</b>인지 확인 → 아래 <b>‘WAYPOINT’에 액세스하도록 허용</b> → <b>허용</b></li></ol>
      <div class="tip">이 앱이 받는 권한은 <b>DJI Fly 미션 폴더 접근</b>, <b>위치</b>(현장 등록), <b>인터넷</b>(지도) 세 가지뿐입니다.</div>`,
    action: ['내보내기 탭으로', 'export'],
  });
  steps.push({
    id: 'field', where: '조종기 · 현장', title: '현장에서 웨이포인트 등록',
    body: `<ol><li>앱 <b>등록</b> 탭에서 지점마다 이동 → GPS가 <b style="color:var(--ok)">초록</b>이 될 때까지 대기 → 높이 확인 → <b>📍 이 위치 등록</b></li>
      <li>차량이면 <b>정차 후</b> 등록. 최소 2개 이상.</li></ol>`,
    action: ['등록 탭으로', 'register'],
  });
  steps.push({ ...dummy, where: '조종기 · DJI Fly' });
  steps.push({
    id: 'app-put', where: '앱 · 내보내기', title: 'DJI Fly에 넣기',
    body: `<ol><li>내보내기 탭 › <b>덮어쓸 미션</b>에서 방금 만든 더미 미션(🆕 맨 위)을 고르기</li>
      <li><b>🚁 DJI Fly에 넣기</b> → 확인 창에서 웨이포인트 개수를 보고 <b>넣기</b></li></ol>
      <div class="tip">✅ 앱은 DJI Fly가 만든 미션 파일을 지우지 않고 <b>내용만 바꿔서</b> DJI Fly가 읽을 수 있는 권한을 그대로 유지합니다.<br>
      ⛔ Total Commander 같은 파일 관리자로 Android/data에 직접 붙여넣지 마세요. 권한이 바뀌어 웨이포인트 목록이 비어 보입니다.</div>`,
    action: ['내보내기 탭으로', 'export'],
  });
  steps.push({ ...fly, where: '조종기' });
  return steps;
}

// RC Pro 2 단독: 조종기 브라우저 + Total Commander로 PC 없이 처리
function soloSteps(dummy, fly) {
  const WP = P('내부 저장소', 'Android', 'data', 'dji.go.v5', 'files', 'waypoint');
  return [
    {
      id: 'solo-setup', where: '최초 1회', title: '준비물 확인',
      body: `<ul><li>조종기에 <b>Total Commander</b> 설치 — 더미 미션 KMZ를 <b>꺼내 오는 용도</b> (조종기에 플레이스토어가 없어 PC에서 adb로 한 번 설치)</li>
        <li>처음 <b>Android › data</b>를 열 때 나오는 시스템 화면에서 <b>“이 폴더 사용” → “허용”</b></li>
        <li>조종기 브라우저로 이 앱 주소를 열어 두기</li>
        <li>마지막 덮어쓰기는 <b>PC가 필요</b>합니다 (USB 케이블, 원클릭 스크립트 <b>tools\\upload-kmz.bat</b>)</li></ul>`,
    },
    {
      id: 'field', where: '조종기 · 현장', title: '현장에서 웨이포인트 등록',
      body: `<ol><li>조종기 브라우저로 이 앱을 열고 <b>등록</b> 탭에서 위치 권한 허용</li>
        <li>지점마다 이동 → GPS가 <b style="color:var(--ok)">초록</b>이 될 때까지 대기 → 높이 확인 → <b>📍 이 위치 등록</b></li>
        <li>차량이면 <b>정차 후</b> 등록. 최소 2개 이상.</li></ol>`,
      action: ['등록 탭으로', 'register'],
    },
    { ...dummy, where: '조종기' },
    {
      id: 'copy', where: '조종기 · Total Commander', title: '더미 파일을 Download로 복사',
      body: `<ol><li>Total Commander에서 이동:</li></ol>${WP}
        <ol start="2"><li>가장 최근 폴더(긴 영문·숫자 이름)를 열고 안의 <b>.kmz</b>를 길게 눌러 <b>복사</b></li>
        <li>대상 폴더로 <b>내부 저장소 › Download</b>를 골라 붙여넣기 (Download로 <b>꺼내 오는 것</b>은 문제없음)</li></ol>
        <div class="tip">💡 템플릿은 한 번 넣으면 앱이 기억합니다. 같은 더미 미션에 계속 덮어쓸 거라면 이 단계와 다음 단계는 처음 한 번만 하면 됩니다.</div>`,
    },
    {
      id: 'tpl', where: '조종기 · 브라우저', title: '템플릿 넣기',
      body: `<ol><li>이 앱의 <b>내보내기</b> 탭 › <b>📂 템플릿 KMZ 선택</b> › <b>Download</b>에 복사한 .kmz 선택</li>
        <li>“템플릿 준비됨”이 뜨면 완료</li></ol>`,
      action: ['내보내기 탭으로', 'export'],
    },
    {
      id: 'build', where: '조종기 · 브라우저', title: 'KMZ 만들기',
      body: `<ol><li>먼저 Total Commander에서 <b>Download</b>에 남아 있는 <b>같은 이름의 옛 .kmz를 삭제</b> (그래야 이름 뒤에 “(1)”이 붙지 않음)</li>
        <li>미션 설정 확인 후 <b>📦 KMZ 만들기</b> → <b>Download</b>에 템플릿과 같은 이름으로 저장</li></ol>`,
      action: ['내보내기 탭으로', 'export'],
    },
    {
      id: 'replace', where: 'PC (USB 연결)', title: '미션 폴더에 덮어쓰기',
      body: `<div class="tip" style="margin:0 0 8px">⛔ <b>Total Commander로 Android/data 안에 붙여넣지 마세요.</b> 조종기 안에서 복사하면 파일이 “만든 앱만 읽기” 권한으로 생겨 DJI Fly가 읽지 못하고 <b>웨이포인트 목록이 비어 보입니다.</b> (실기 확인)</div>
        <b>방법 A — 원클릭 스크립트 (권장)</b>
        <ol><li>조종기를 PC에 USB 연결 (USB 디버깅 켜짐)</li>
        <li>PC에서 <b>tools\\upload-kmz.bat</b> 더블클릭 → Download의 가장 최근 KMZ를 같은 이름의 미션 폴더에 자동으로 넣고 읽기 권한까지 맞춤</li></ol>
        <b>방법 B — 파일 탐색기로 끌어다 놓기</b>
        <ol><li>USB 연결 → 조종기 알림에서 <b>파일 전송</b></li>
        <li>PC 탐색기에서 <b>Download</b>의 새 .kmz를 아래 경로의 <b>같은 이름 폴더</b>로 복사 → 덮어쓰기</li></ol>${P('DJI RC PRO 2', '내부 공유 저장용량', 'Android', 'data', 'dji.go.v5', 'files', 'waypoint', '긴 이름 폴더')}
        <ol start="3"><li>파일 이름 뒤에 “(1)”이 붙어 있으면 지워서 폴더 이름과 똑같이 맞추기</li></ol>`,
    },
    { ...fly, where: '조종기' },
  ];
}
function markGuide(id) {
  const d = (state.guide.done[state.guide.ctrl] ||= []);
  if (!d.includes(id)) d.push(id);
  LS.set('wp.guide', state.guide);
}
function renderGuide() {
  const ctrl = state.guide.ctrl;
  $$('#ctrlChips button').forEach((b) => b.classList.toggle('on', b.dataset.c === ctrl));
  const steps = guideSteps(ctrl);
  const done = state.guide.done[ctrl] || [];
  if (M().points.length >= 2 && !done.includes('field')) done.push('field');
  const cur = steps.findIndex((s) => !done.includes(s.id));
  $('#guideBar').style.width = (done.filter((d) => steps.some((s) => s.id === d)).length / steps.length) * 100 + '%';
  $('#guideSteps').innerHTML = steps.map((s, i) => {
    const isDone = done.includes(s.id);
    return `<li class="${isDone ? 'done' : ''} ${i === cur ? 'current' : ''}" id="g-${s.id}">
      <div class="g-head"><span class="g-n">${i + 1}</span><span class="g-title">${s.title}</span><span class="g-where">${s.where}</span></div>
      ${i === cur || !isDone ? `<div class="g-body">${s.body}</div>` : ''}
      <div class="g-actions">
        ${s.action ? `<button class="ghost" data-goto="${s.action[1]}">${s.action[0]}</button>` : ''}
        <button class="${isDone ? 'ghost' : 'primary'}" data-gdone="${s.id}">${isDone ? '다시 하기' : '완료 ✓'}</button>
      </div></li>`;
  }).join('') + `<li><button class="ghost" id="guideReset" style="width:100%">처음부터 다시 (새 미션 업로드)</button></li>`;
  $$('[data-gdone]').forEach((b) => (b.onclick = () => {
    const id = b.dataset.gdone, list = (state.guide.done[ctrl] ||= []);
    const k = list.indexOf(id);
    if (k >= 0) list.splice(k, 1); else list.push(id);
    LS.set('wp.guide', state.guide); renderGuide();
    const next = document.querySelector('.guide-steps li.current');
    next?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }));
  $('#guideReset').onclick = () => { state.guide.done[ctrl] = []; LS.set('wp.guide', state.guide); renderGuide(); window.scrollTo(0, 0); };
}
$$('#ctrlChips button').forEach((b) => (b.onclick = () => { state.guide.ctrl = b.dataset.c; LS.set('wp.guide', state.guide); renderGuide(); }));

// ================= 튜토리얼(코치마크) =================
const COACH = [
  { sel: '#hint', title: '실시간 안내', text: '지금 무엇을 하면 되는지 여기에 계속 표시됩니다. 색이 초록이면 등록해도 좋은 상태예요.' },
  { sel: '#gpsCard', title: 'GPS 정확도', text: '초록(±5m 이내)일 때 등록하세요. 노랑은 보통, 빨강은 부정확합니다. 건물·나무 아래, 차 안에서는 낮아집니다.' },
  { sel: '#heightCard', title: '높이 입력', text: '이 지점에서 드론이 날 높이(m)입니다. 기준은 “이륙 지점”! 언덕 위처럼 지면이 높은 곳이면 그만큼 더해 주세요.' },
  { sel: '#actionCard', title: '동작과 짐벌', text: '도착했을 때 사진 촬영, 녹화 시작/종료, 대기 등을 정하고 카메라 각도(짐벌)를 맞춥니다. 나중에 목록에서 바꿀 수 있어요.' },
  { sel: '.register-wrap', title: '등록 버튼', text: '지점에 도착해 누르면 등록됩니다. “정밀 등록”은 5초 동안 제자리에서 평균을 내 더 정확해요. 실수하면 “마지막 지점 취소”.' },
  { sel: '#minimap', optional: true, title: '미니 지도', text: '현재 위치(파란 점)와 등록한 지점을 작게 보여 줍니다. − / + 로 크기 조절, ◎ 는 내 위치로 돌아가기, × 로 닫기. 닫으면 🗺️ 버튼으로 다시 열 수 있어요.' },
  { sel: '.tabbar', title: '다음 단계', text: '목록: 지도에서 확인·수정 / 내보내기: DJI Fly용 KMZ 만들기 / 가이드: 조종기에 넣는 방법을 단계별로 안내합니다.' },
];
let coachI = 0;
function showCoach(i) {
  coachI = i;
  const step = COACH[i];
  if (!step) return endCoach();
  switchTabSilently('register');
  const el = $(step.sel);
  if (step.optional && (!el || el.classList.contains('hidden'))) return showCoach(i + 1);
  if (getComputedStyle(el).position !== 'fixed') {
    const top = el.getBoundingClientRect().top + window.scrollY - $('.topbar').offsetHeight - 12;
    window.scrollTo(0, Math.max(0, top - 40));
  }
  requestAnimationFrame(() => {
    const r = el.getBoundingClientRect(), pad = 6;
    const hole = $('#coachHole');
    Object.assign(hole.style, { left: r.left - pad + 'px', top: r.top - pad + 'px', width: r.width + pad * 2 + 'px', height: r.height + pad * 2 + 'px' });
    $('#coachStep').textContent = `${i + 1} / ${COACH.length}`;
    $('#coachTitle').textContent = step.title;
    $('#coachText').textContent = step.text;
    $('#coachNext').textContent = i === COACH.length - 1 ? '시작하기' : '다음';
    const box = $('#coachBox');
    $('#coach').classList.remove('hidden');
    const bh = box.offsetHeight, vh = window.innerHeight;
    box.style.top = (r.bottom + 16 + bh < vh ? r.bottom + 16 : Math.max(12, r.top - bh - 16)) + 'px';
  });
}
function switchTabSilently(name) {
  $$('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + name));
  $$('.tabbar button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  renderMinimap();
}
function endCoach() { $('#coach').classList.add('hidden'); LS.set('wp.tutorialDone', true); window.scrollTo(0, 0); }
$('#coachNext').onclick = () => showCoach(coachI + 1);
$('#coachSkip').onclick = endCoach;
$('#helpBtn').onclick = () => showCoach(0);
window.addEventListener('resize', () => { if (!$('#coach').classList.contains('hidden')) showCoach(coachI); });

// ================= 화면 켜짐 유지 =================
let wakeLock = null;
async function keepAwake() {
  try { if ('wakeLock' in navigator && document.visibilityState === 'visible') wakeLock = await navigator.wakeLock.request('screen'); } catch { /* 무시 */ }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') keepAwake(); });

// ================= 렌더 =================
function loadMissionUI() {
  const m = M(), s = m.settings;
  $('#missionName').textContent = m.name;
  heightInput.value = s.nextHeight ?? s.defaultHeight;
  $$('#heightChips button').forEach((b) => b.classList.toggle('on', Number(b.dataset.h) === Number(heightInput.value)));
  $('#gimbalInput').value = s.nextGimbal ?? s.defaultGimbal;
  $('#gimbalVal').textContent = $('#gimbalInput').value + '°';
  $('#hoverInput').value = s.hoverSec;
  setAction(s.nextAction || 'none');
  renderAll();
}
function renderAll() {
  const m = M();
  $('#missionName').textContent = m.name;
  $('#undoBtn').disabled = !m.points.length;
  $('#takeoffBtn').textContent = m.takeoff ? '🛫 다시' : '🛫 이륙';
  const c = $('#countBadge'); c.textContent = m.points.length; c.classList.toggle('hidden', !m.points.length);
  renderGps();
  drawMini();
  if ($('#tab-list').classList.contains('active')) renderList();
  if ($('#tab-export').classList.contains('active')) renderExport();
  if ($('#tab-guide').classList.contains('active')) renderGuide();
}

// ================= 시작 =================
(async function init() {
  onLayoutChange();
  loadMissionUI();
  await loadSavedTemplate();
  startGps();
  keepAwake();
  const tab = LS.get('wp.tab', 'register');
  switchTab(['register', 'list', 'export', 'guide'].includes(tab) ? tab : 'register');
  if (!LS.get('wp.tutorialDone', false)) setTimeout(() => showCoach(0), 600);
  if (!NATIVE && 'serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
