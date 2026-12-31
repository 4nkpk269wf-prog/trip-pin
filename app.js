'use strict';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const RED = '#e4002b';
const DETOUR = 1.3;        // 직선거리 → 실제 보행거리 보정
const WALK_LIMIT = 2000;   // 이보다 먼 구간은 처음에 '교통수단'으로 간주 (m)

/* ---------- 저장소 ---------- */
let db;
const openDb = () => new Promise((ok, no) => {
  const r = indexedDB.open('trip-pin', 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore('trips', { keyPath: 'id' });
    r.result.createObjectStore('pins', { keyPath: 'id' });
  };
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});
const all = store => new Promise((ok, no) => {
  const r = db.transaction(store).objectStore(store).getAll();
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});
// 여러 변경을 한 번에(전부 성공 또는 전부 취소) 기록
const write = fn => new Promise((ok, no) => {
  const t = db.transaction(['trips', 'pins'], 'readwrite');
  t.oncomplete = () => ok();
  t.onabort = t.onerror = () => no(t.error);
  fn(t.objectStore('trips'), t.objectStore('pins'));
});
const conf = {
  get: (k, d) => { try { return localStorage.getItem('tp-' + k) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem('tp-' + k, v); } catch { /* 저장 불가 환경 */ } },
};

/* ---------- 상태와 계산 ---------- */
let trips = [], pins = [], trip = null, day = 'all', active = null;
const stride = () => (Number(conf.get('stride', 70)) || 70) / 100;

function meters(a, b) {
  const R = 6371008.8, q = Math.PI / 180;
  const h = Math.sin((b.lat - a.lat) * q / 2) ** 2 +
    Math.cos(a.lat * q) * Math.cos(b.lat * q) * Math.sin((b.lng - a.lng) * q / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
const fmtM = m => m < 1000 ? Math.round(m) + 'm' : (m / 1000).toFixed(m < 100000 ? 1 : 0) + 'km';
const pad = n => String(n).padStart(2, '0');
// 여행지 현지 시각을 문자열 그대로 보관 → 귀국 후 시간대가 바뀌어도 날짜가 안 밀림
const nowLocal = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const dayNo = s => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 864e5;
const dayLabel = s => `${+s.slice(5, 7)}월 ${+s.slice(8, 10)}일 (${'일월화수목금토'[new Date(dayNo(s) * 864e5).getUTCDay()]})`;

function calcDays() {
  const by = new Map();
  pins.filter(p => p.tripId === trip?.id)
    .sort((a, b) => a.at.localeCompare(b.at) || a.created - b.created)
    .forEach(p => { const d = p.at.slice(0, 10); by.has(d) ? by.get(d).push(p) : by.set(d, [p]); });
  const first = by.keys().next().value;
  return [...by].map(([date, list]) => {
    let dist = 0, walk = 0;
    const legs = list.slice(1).map((p, i) => {
      const m = meters(list[i], p);
      const mode = p.leg?.from === list[i].id ? p.leg.mode : m <= WALK_LIMIT ? 'walk' : 'ride';
      dist += m;
      if (mode === 'walk') walk += m;
      return { m, mode, from: list[i].id };
    });
    const est = Math.round(walk * DETOUR / stride());
    const real = trip.steps?.[date];
    return { date, list, legs, dist, est, real, steps: real ?? est, n: dayNo(date) - dayNo(first) + 1 };
  });
}

/* ---------- 화면 ---------- */
const shownDays = (days = calcDays()) => day === 'all' ? days : days.filter(d => d.date === day);
let urls = [];
function render() {
  const days = calcDays();
  if (day !== 'all' && !days.some(d => d.date === day)) day = 'all';
  const shown = shownDays(days);
  const sum = f => shown.reduce((s, d) => s + f(d), 0);

  $('tripName').textContent = trip ? trip.name : '여행';
  $('sDist').textContent = fmtM(sum(d => d.dist));
  $('sStep').textContent = sum(d => d.steps).toLocaleString();
  const real = shown.filter(d => d.real != null).length;
  $('sStepL').textContent = !real ? '걸음 (추정)' : real === shown.length ? '걸음 (실제)' : '걸음 (일부 추정)';
  $('sPin').textContent = sum(d => d.list.length);
  $('days').innerHTML = days.length ? `<button data-day="all" aria-pressed="${day === 'all'}">전체</button>` +
    days.map(d => `<button data-day="${d.date}" aria-pressed="${day === d.date}">${d.n}일차 ${+d.date.slice(5, 7)}/${+d.date.slice(8)}</button>`).join('') : '';

  urls.forEach(URL.revokeObjectURL);
  urls = [];
  const src = b => { const u = URL.createObjectURL(b); urls.push(u); return u; };
  $('list').innerHTML = shown.map(d =>
    `<h3>${dayLabel(d.date)}</h3>` + d.list.map((p, i) => {
      const l = d.legs[i];
      return `<article class="pin${l ? '' : ' last'}${active === p.id ? ' on' : ''}" data-id="${esc(p.id)}">
        <span class="num">${i + 1}</span>
        <button class="go">${esc(p.name || '이름 없는 핀')}<span>${esc(p.at.slice(11, 16))}</span></button>
        ${p.note ? `<p>${esc(p.note)}</p>` : ''}
        ${p.photos.length ? `<div class="ph">${p.photos.map(b => `<button class="zoom" aria-label="사진 크게 보기"><img src="${src(b)}" alt=""></button>`).join('')}</div>` : ''}
        <button class="ed">수정</button>
        ${l ? `<div><button class="leg" data-to="${esc(d.list[i + 1].id)}" data-from="${esc(l.from)}" data-mode="${l.mode}" aria-label="이동 수단 바꾸기">${l.mode === 'walk' ? '도보' : '교통수단'} · 직선 ${fmtM(l.m)}${l.mode === 'walk' ? ` · 약 ${Math.round(l.m * DETOUR / stride()).toLocaleString()}걸음` : ''}</button></div>` : ''}
      </article>`;
    }).join('')).join('') ||
    `<div class="empty"><p>첫 목적지에 도착하면 핀을 찍어 보세요.<br>다음 핀부터 붉은 선으로 이어집니다.</p>${pins.length ? '' : '<button id="demo">도쿄 예시로 둘러보기</button>'}</div>`;
  drawMap(shown);
}
let toastT;
function toast(s) {
  $('toast').textContent = s;
  $('toast').classList.add('on');
  clearTimeout(toastT);
  toastT = setTimeout(() => $('toast').classList.remove('on'), 3200);
}
const save = async fn => {
  try { await write(fn); return true; }
  catch (e) { console.error(e); toast('저장하지 못했어요. 폰의 저장 공간을 확인해 주세요.'); return false; }
};

/* ---------- 지도 (OpenFreeMap + MapLibre, 키 없음) ---------- */
let map, me, markers = new Map();
function mapMsg(s) { $('mapMsg').textContent = s; $('mapMsg').hidden = !s; }

let loading = false;
async function loadMap() {
  if (map || loading) return;
  loading = true;
  try {
    const res = await fetch('https://tiles.openfreemap.org/styles/liberty');
    if (!res.ok) throw new Error('style ' + res.status);
    const style = await res.json();
    // 지명은 한국어가 있으면 한국어, 없으면 현지어
    for (const l of style.layers) {
      if (JSON.stringify(l.layout?.['text-field'] ?? '').includes('name')) l.layout['text-field'] = ['coalesce', ['get', 'name:ko'], ['get', 'name']];
    }
    let c = { lat: 35.6812, lng: 139.7671, z: 11 };
    try { c = JSON.parse(conf.get('view')) || c; } catch { /* 기본 위치 */ }
    const m = new maplibregl.Map({
      container: 'map', style, center: [c.lng, c.lat], zoom: c.z,
      attributionControl: false, dragRotate: false, pitchWithRotate: false, touchPitch: false,
    });
    m.touchZoomRotate.disableRotation();
    m.addControl(new maplibregl.AttributionControl({ compact: true }), 'top-right');
    m.on('moveend', () => { const p = m.getCenter(); conf.set('view', JSON.stringify({ lat: p.lat, lng: p.lng, z: m.getZoom() })); });
    m.on('dragstart', () => { if (placing) placing.moved = true; });
    m.on('error', e => console.warn('map', e.error?.message));
    await new Promise(ok => m.once('style.load', ok));
    m.addSource('route', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    const round = { 'line-join': 'round', 'line-cap': 'round' };
    m.addLayer({ id: 'route-edge', type: 'line', source: 'route', layout: round, paint: { 'line-color': '#fff', 'line-width': 8 } });
    m.addLayer({ id: 'route', type: 'line', source: 'route', layout: round, paint: { 'line-color': RED, 'line-width': 4.5 } });
    m.addImage('arrow', arrow(), { pixelRatio: 2 });
    m.addLayer({ id: 'route-arrow', type: 'symbol', source: 'route', filter: ['==', ['geometry-type'], 'Point'], layout: { 'icon-rotate': ['get', 'turn'], 'icon-rotation-alignment': 'map', 'icon-image': 'arrow', 'icon-allow-overlap': true, 'icon-ignore-placement': true } });
    map = m;
    mapMsg('');
    if (placing) { $('cross').hidden = false; $('placeOk').disabled = false; }
    drawMap(shownDays());
    fit();
  } catch (e) {
    console.error(e);
    mapMsg('지도를 불러오지 못했어요. 인터넷이 연결되면 다시 시도합니다. 그동안 현재 위치로 핀을 찍을 수 있어요.');
  }
  loading = false;
}
addEventListener('online', loadMap);

function arrow() {
  const c = document.createElement('canvas'), x = c.getContext('2d');
  c.width = c.height = 36;
  x.moveTo(9, 6); x.lineTo(30, 18); x.lineTo(9, 30); x.closePath();
  x.lineJoin = 'round'; x.lineWidth = 6; x.strokeStyle = '#fff'; x.stroke();
  x.fillStyle = RED; x.fill();
  return x.getImageData(0, 0, 36, 36);
}
function drawMap(shown) {
  if (!map) return;
  markers.forEach(m => m.remove());
  markers.clear();
  const features = [];
  for (const d of shown) {
    d.list.forEach((p, i) => {
      // 구간마다 선 하나와 가운데 방향 화살표 하나
      const n = d.list[i + 1];
      if (n) {
        const A = maplibregl.MercatorCoordinate.fromLngLat(p), B = maplibregl.MercatorCoordinate.fromLngLat(n);
        const mid = new maplibregl.MercatorCoordinate((A.x + B.x) / 2, (A.y + B.y) / 2).toLngLat();
        const turn = Math.atan2(B.y - A.y, B.x - A.x) * 180 / Math.PI;
        features.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[p.lng, p.lat], [n.lng, n.lat]] } },
          { type: 'Feature', properties: { turn }, geometry: { type: 'Point', coordinates: [mid.lng, mid.lat] } });
      }
      const el = document.createElement('button');
      el.className = 'mk' + (active === p.id ? ' on' : '');
      el.setAttribute('aria-label', `${i + 1}번 핀 ${p.name}`);
      el.innerHTML = `<svg viewBox="-1.5 -1.5 27 35"><path d="M12 32C12 32 0 19 0 12a12 12 0 0 1 24 0c0 7-12 20-12 20z" fill="${RED}" stroke="#fff" stroke-width="2"/></svg><b>${i + 1}</b>`;
      el.onclick = e => { e.stopPropagation(); if (!placing) select(p.id, true); };
      markers.set(p.id, new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([p.lng, p.lat]).addTo(map));
    });
  }
  map.getSource('route').setData({ type: 'FeatureCollection', features });
}
const wide = () => matchMedia('(min-width:760px)').matches;
function fit() {
  if (!map || !markers.size) return;
  const b = new maplibregl.LngLatBounds();
  markers.forEach(m => b.extend(m.getLngLat()));
  map.fitBounds(b, { duration: 0, maxZoom: 15, padding: wide() ? { top: 110, bottom: 40, left: 450, right: 50 } : { top: 142, bottom: innerHeight * .44 + 16, left: 40, right: 40 } });
}
// 목록에 가리지 않는 영역의 가운데로 이동
function focus(p) {
  map.easeTo({ center: [p.lng, p.lat], offset: wide() ? [200, 0] : [0, -innerHeight * .18], duration: 300 });
}
function select(id, scroll) {
  const p = pins.find(x => x.id === id);
  if (!p) return;
  active = id;
  setFull(false);
  render();
  if (map) focus({ lat: p.lat, lng: p.lng });
  if (scroll) document.querySelector('.pin.on')?.scrollIntoView({ block: 'start' });
}
function setFull(on) { $('sheet').classList.toggle('full', on); $('grip').setAttribute('aria-expanded', on); }

/* ---------- 핀 위치 정하기 ---------- */
let placing = null; // {id?, moved, pos, name}
function gps(want) {
  if (!navigator.geolocation) { $('placeMsg').textContent = '이 브라우저는 위치를 지원하지 않아요.'; return; }
  $('placeMsg').textContent = '현재 위치를 찾는 중…';
  navigator.geolocation.getCurrentPosition(r => {
    if (placing !== want) return;
    if (want.name) return; // 이미 검색으로 고른 곳이 있으면 그대로 둠
    const pos = { lat: r.coords.latitude, lng: r.coords.longitude };
    want.pos = pos;
    if (map) {
      if (!me) { const dot = document.createElement('div'); dot.className = 'me'; me = new maplibregl.Marker({ element: dot }); }
      me.setLngLat([pos.lng, pos.lat]).addTo(map);
      if (!want.moved) map.jumpTo({ center: [pos.lng, pos.lat], zoom: Math.max(map.getZoom(), 16) });
    }
    $('placeOk').disabled = false;
    $('placeMsg').textContent = `현재 위치를 찾았어요 (오차 약 ${Math.round(r.coords.accuracy)}m).` + (map ? ' 지도를 움직여 맞춰 보세요.' : '');
  }, e => {
    if (placing !== want || want.name) return;
    $('placeMsg').textContent = (e.code === 1 ? '위치 권한이 꺼져 있어요.' : '현재 위치를 찾지 못했어요.') + (map ? ' 장소를 검색하거나 지도를 움직여 주세요.' : ' 잠시 후 내 위치를 다시 눌러 주세요.');
  }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
}
function startPlace(pin) {
  const want = placing = { id: pin?.id, moved: !!pin, pos: null, name: '' };
  $('find').value = $('hits').innerHTML = '';
  $('sheet').hidden = true;
  $('placeBar').hidden = false;
  $('cross').hidden = !map;
  $('placeOk').disabled = !map;
  if (pin && map) { map.jumpTo({ center: [pin.lng, pin.lat] }); $('placeMsg').textContent = '지도를 움직여 새 위치에 맞춰 주세요.'; }
  else gps(want);
}
function endPlace() {
  placing = null;
  $('sheet').hidden = false;
  $('placeBar').hidden = $('cross').hidden = true;
}
$('add').onclick = () => startPlace();
$('placeCancel').onclick = endPlace;
$('placeGps').onclick = () => { placing.moved = false; placing.name = ''; $('hits').innerHTML = ''; gps(placing); };
$('placeOk').onclick = async () => {
  const c = map?.getCenter();
  const pos = c ? { lat: c.lat, lng: c.lng } : placing.pos, name = placing.name;
  const old = pins.find(p => p.id === placing.id);
  if (!pos) return;
  if (old) {
    const next = { ...old, ...pos };
    if (!await save((t, s) => s.put(next))) return;
    pins[pins.indexOf(old)] = next;
    endPlace();
    select(old.id, true);
  } else { endPlace(); openPin(null, pos, name); }
};

/* ---------- 장소 검색: OpenStreetMap Nominatim ----------
   이용 규칙: 입력 중 자동 검색 금지, 1초에 1번 이하 → 검색을 눌렀을 때만 요청하고 결과는 기억 */
const found = new Map();
let lastFind = 0, finding = false;
async function askNominatim(q) {
  const u = new URL('https://nominatim.openstreetmap.org/search');
  u.search = new URLSearchParams({ q, format: 'jsonv2', limit: 10, 'accept-language': 'ko,en' });
  if (map) { // 지금 보는 지역의 결과를 우선 (그 밖도 검색됨)
    const c = map.getCenter();
    u.searchParams.set('viewbox', [c.lng - .5, c.lat + .4, c.lng + .5, c.lat - .4].map(n => n.toFixed(1)).join());
  }
  if (found.has(u.href)) return found.get(u.href);
  await new Promise(ok => setTimeout(ok, Math.max(0, lastFind + 1100 - Date.now())));
  lastFind = Date.now();
  const res = await fetch(u, { signal: AbortSignal.timeout?.(15000) });
  if (!res.ok) throw new Error('search ' + res.status);
  const list = (await res.json()).map(p => ({ lat: +p.lat, lng: +p.lon, name: p.name || p.display_name.split(',')[0], addr: p.display_name }))
    .filter(p => Number.isFinite(p.lat) && Number.isFinite(p.lng));
  found.set(u.href, list);
  return list;
}
async function findPlaces(q) {
  const base = q.endsWith('역') ? q.slice(0, -1).trim() : '';
  if (!base) return askNominatim(q);
  // 지도에는 역 이름이 '시부야'처럼 '역' 없이 등록된 곳이 많아 역만 따로 먼저 찾음
  const word = base.split(/\s+/).at(-1), out = [];
  for (const p of await askNominatim('[railway=station] ' + base)) {
    if (!p.name.includes(word)) continue;
    const name = p.name.endsWith('역') ? p.name : p.name + '역';
    if (!out.some(x => x.name === name && meters(x, p) < 1000)) out.push({ ...p, name }); // 노선별 중복 제거
  }
  for (const p of await askNominatim(q)) if (!out.some(x => x.name === p.name && meters(x, p) < 1000)) out.push(p);
  return out;
}
$('findForm').onsubmit = async e => {
  e.preventDefault();
  const q = $('find').value.trim(), want = placing;
  if (!q || finding) return;
  finding = true;
  $('find').blur();
  $('hits').innerHTML = '<p>찾는 중…</p>';
  let html;
  try {
    const c = map?.getCenter();
    html = (await findPlaces(q)).map(p => `<button type="button" data-lat="${p.lat}" data-lng="${p.lng}" data-name="${esc(p.name.slice(0, 60))}">${esc(p.name)}<span>${c ? fmtM(meters(c, p)) + ' · ' : ''}${esc(p.addr)}</span></button>`).join('')
      || '<p>찾는 곳이 없어요. 도시 이름을 붙이거나 영어, 현지어로 검색해 보세요.</p>';
  } catch (err) { console.error(err); html = '<p>검색하지 못했어요. 인터넷 연결을 확인하고 다시 눌러 주세요.</p>'; }
  finding = false;
  if (placing === want) { $('hits').innerHTML = html; $('hits').scrollTop = 0; }
};
$('hits').onclick = e => {
  const b = e.target.closest('button');
  if (!b) return;
  const pos = { lat: +b.dataset.lat, lng: +b.dataset.lng };
  Object.assign(placing, { pos, name: b.dataset.name, moved: true });
  $('hits').innerHTML = '';
  map?.jumpTo({ center: [pos.lng, pos.lat], zoom: 16 });
  $('placeOk').disabled = false;
  $('placeMsg').textContent = `${b.dataset.name} 위치예요.` + (map ? ' 지도를 움직여 더 맞출 수 있어요.' : '');
};

/* ---------- 핀 입력 ---------- */
let edit = null; // {pin, pos, photos, urls}
function openPin(pin, pos, name) {
  edit = { pin, pos, photos: [...(pin?.photos || [])], urls: [], busy: 0 };
  $('pinTitle').textContent = pin ? '핀 수정' : '새 핀';
  $('pName').value = pin?.name || name || '';
  $('pNote').value = pin?.note || '';
  // 지난 날짜 탭을 보고 있었다면 그날 놓친 핀으로 보고 날짜를 맞춤
  const now = nowLocal();
  $('pAt').value = pin?.at || (day !== 'all' && day < now.slice(0, 10) ? day + now.slice(10) : now);
  $('pLate').hidden = !!pin || !name;
  $('pDel').parentElement.hidden = !pin;
  $('pSave').disabled = false;
  drawPhotos();
  $('pinDlg').showModal();
}
function drawPhotos() {
  edit.urls.forEach(URL.revokeObjectURL);
  edit.urls = edit.photos.map(b => URL.createObjectURL(b));
  $('pPhotos').innerHTML = edit.urls.map((u, i) => `<div><img src="${u}" alt="첨부 사진 ${i + 1}"><button type="button" data-rm="${i}" aria-label="사진 ${i + 1} 빼기">×</button></div>`).join('') +
    `<button type="button" id="pAdd">${edit.busy ? '처리 중' : '사진 추가'}</button>`;
}
$('pPhotos').onclick = e => {
  const rm = e.target.closest('[data-rm]');
  if (rm) { edit.photos.splice(+rm.dataset.rm, 1); drawPhotos(); }
  else if (e.target.id === 'pAdd') $('pFile').click();
};
// 폰 사진은 크므로 긴 변 1600px JPEG로 줄여 저장
async function shrink(file) {
  const u = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = u;
    await img.decode();
    const k = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * k));
    c.height = Math.max(1, Math.round(img.naturalHeight * k));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const b = await new Promise(r => c.toBlob(r, 'image/jpeg', .82));
    if (!b) throw new Error('encode');
    return b;
  } finally { URL.revokeObjectURL(u); }
}
$('pFile').onchange = async e => {
  const files = [...e.target.files], cur = edit;
  e.target.value = '';
  cur.busy++;
  $('pSave').disabled = true;
  drawPhotos();
  for (const f of files) {
    try { cur.photos.push(await shrink(f)); } catch { toast(`${f.name} 사진은 열 수 없어요.`); }
  }
  cur.busy--;
  if (edit === cur) { $('pSave').disabled = cur.busy > 0; drawPhotos(); }
};
$('pinForm').onsubmit = async e => {
  e.preventDefault();
  if (edit.busy) return;
  $('pSave').disabled = true;
  const old = edit.pin;
  const p = {
    ...(old || { id: uid(), tripId: trip?.id, created: Date.now(), ...edit.pos }),
    name: $('pName').value.trim(), note: $('pNote').value.trim(), at: $('pAt').value.slice(0, 16), photos: edit.photos,
  };
  const fresh = trip ? null : { id: uid(), name: '내 여행', created: Date.now(), steps: {} };
  if (fresh) p.tripId = fresh.id;
  const ok = await save((t, s) => { if (fresh) t.put(fresh); s.put(p); });
  $('pSave').disabled = false;
  if (!ok) return;
  if (fresh) { trips.push(fresh); trip = fresh; conf.set('trip', fresh.id); }
  old ? pins[pins.findIndex(x => x.id === p.id)] = p : pins.push(p);
  $('pinDlg').close();
  day = p.at.slice(0, 10);
  select(p.id, true);
  navigator.storage?.persist?.().catch(() => {});
};
$('pDel').onclick = async () => {
  const p = edit.pin;
  if (!confirm('이 핀과 사진을 삭제할까요?') || !await save((t, s) => s.delete(p.id))) return;
  pins = pins.filter(x => x.id !== p.id);
  $('pinDlg').close();
  render();
};
$('pMove').onclick = () => {
  const p = edit.pin;
  if (!map) return toast('지도가 열려 있을 때 위치를 바꿀 수 있어요.');
  $('pinDlg').close();
  startPlace(p);
};
$('pinDlg').addEventListener('close', () => { edit?.urls.forEach(URL.revokeObjectURL); edit = null; });

/* ---------- 목록 조작 ---------- */
$('grip').onclick = () => setFull(!$('sheet').classList.contains('full'));
$('days').onclick = e => {
  const b = e.target.closest('[data-day]');
  if (b) { day = b.dataset.day; active = null; render(); $('list').scrollTop = 0; fit(); }
};
$('list').onclick = async e => {
  if (e.target.id === 'demo') return demo();
  const b = e.target.closest('button'), id = e.target.closest('.pin')?.dataset.id;
  if (!b) return;
  if (b.className === 'go') select(id, true);
  else if (b.className === 'ed') openPin(pins.find(p => p.id === id));
  else if (b.className === 'zoom') { $('viewImg').src = b.firstElementChild.src; $('viewDlg').showModal(); }
  else if (b.className === 'leg') {
    const i = pins.findIndex(p => p.id === b.dataset.to);
    const next = { ...pins[i], leg: { from: b.dataset.from, mode: b.dataset.mode === 'walk' ? 'ride' : 'walk' } };
    if (await save((t, s) => s.put(next))) { pins[i] = next; const y = $('list').scrollTop; render(); $('list').scrollTop = y; }
  }
};
document.querySelectorAll('[data-close]').forEach(b => { b.onclick = () => b.closest('dialog').close(); });

/* ---------- 걸음수 ---------- */
let stepDay;
$('stepBtn').onclick = () => {
  const days = calcDays();
  if (!days.length) return toast('핀을 찍은 날부터 걸음수를 적을 수 있어요.');
  if (day === 'all' && days.length > 1) return toast('걸음수를 적을 날짜를 먼저 골라 주세요.');
  stepDay = day === 'all' ? days[0].date : day;
  $('stDate').textContent = dayLabel(stepDay);
  $('stVal').value = trip.steps?.[stepDay] ?? '';
  $('stepDlg').showModal();
};
$('stepForm').onsubmit = async e => {
  e.preventDefault();
  const v = $('stVal').value.replace(/\D/g, ''), steps = { ...trip.steps };
  if (v) steps[stepDay] = +v; else delete steps[stepDay];
  const next = { ...trip, steps };
  if (!await save(t => t.put(next))) return;
  trips[trips.indexOf(trip)] = next;
  trip = next;
  $('stepDlg').close();
  render();
};

/* ---------- 여행 ---------- */
function useTrip(t) { trip = t; day = 'all'; active = null; conf.set('trip', t?.id || ''); render(); fit(); }
function drawTrips() {
  $('trips').innerHTML = trips.map(t => `<div class="trip" data-id="${esc(t.id)}"><button class="pick" aria-pressed="${t === trip}">${esc(t.name)}<small>핀 ${pins.filter(p => p.tripId === t.id).length}개</small></button><button class="danger">삭제</button></div>`).join('');
}
$('tripBtn').onclick = () => { drawTrips(); $('tripDlg').showModal(); };
$('trips').onclick = async e => {
  const b = e.target.closest('button');
  if (!b) return;
  const t = trips.find(x => x.id === b.parentElement.dataset.id);
  if (b.classList.contains('pick')) { $('tripDlg').close(); return useTrip(t); }
  if (!confirm(`'${t.name}' 여행의 핀과 사진을 모두 삭제할까요?`)) return;
  if (!await save((ts, s) => { ts.delete(t.id); pins.forEach(p => { if (p.tripId === t.id) s.delete(p.id); }); })) return;
  trips = trips.filter(x => x !== t);
  pins = pins.filter(p => p.tripId !== t.id);
  if (trip === t) useTrip(trips[0] || null);
  drawTrips();
};
$('tripForm').onsubmit = async e => {
  e.preventDefault();
  const name = $('tName').value.trim();
  if (!name) return;
  const t = { id: uid(), name, created: Date.now(), steps: {} };
  if (!await save(s => s.put(t))) return;
  trips.push(t);
  $('tName').value = '';
  $('tripDlg').close();
  useTrip(t);
};
async function demo() {
  const t = { id: uid(), name: '도쿄 (예시)', created: Date.now(), steps: {} };
  const rows = [
    ['2026-05-03T09:30', 35.7148, 139.7967, '센소지', '아침 일찍 가니 한산하다. 카미나리몬 앞에서 한 컷.'],
    ['2026-05-03T11:20', 35.7156, 139.7745, '우에노 공원', '연못가 산책하고 커피 한 잔.'],
    ['2026-05-03T13:40', 35.6984, 139.7731, '아키하바라', '점심은 규카츠.'],
    ['2026-05-03T18:10', 35.6595, 139.7005, '시부야 스크램블', '사람이 정말 많다!'],
    ['2026-05-04T10:00', 35.6764, 139.6993, '메이지 신궁', '숲길이 좋았다.'],
    ['2026-05-04T11:30', 35.6716, 139.7031, '다케시타 거리', '크레페 먹기.'],
    ['2026-05-04T19:00', 35.6586, 139.7454, '도쿄 타워', '야경으로 마무리.'],
  ];
  const ps = rows.map(([at, lat, lng, name, note], i) => ({ id: uid() + i, tripId: t.id, created: i, at, lat, lng, name, note, photos: [] }));
  if (!await save((ts, s) => { ts.put(t); ps.forEach(p => s.put(p)); })) return;
  trips.push(t);
  pins.push(...ps);
  useTrip(t);
}

/* ---------- 설정 · 백업 ---------- */
$('setBtn').onclick = () => { $('kStride').value = conf.get('stride', 70); $('setDlg').showModal(); };
$('setForm').onsubmit = e => {
  e.preventDefault();
  conf.set('stride', $('kStride').value);
  $('setDlg').close();
  render();
};
const toData = b => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(r.error); r.readAsDataURL(b); });
$('exp').onclick = async () => {
  try {
    const out = [];
    for (const p of pins) out.push({ ...p, photos: await Promise.all(p.photos.map(toData)) });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify({ app: 'trip-pin', v: 1, trips, pins: out })], { type: 'application/json' }));
    a.download = `여행핀-백업-${nowLocal().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  } catch (e) { console.error(e); toast('백업 파일을 만들지 못했어요.'); }
};
$('imp').onclick = () => $('impFile').click();
$('impFile').onchange = async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  let d, ps;
  try {
    d = JSON.parse(await f.text());
    if (d.app !== 'trip-pin') throw new Error('format');
    const ids = new Set(d.trips.map(t => { if (typeof t.id !== 'string' || typeof t.name !== 'string') throw new Error('trip'); return t.id; }));
    ps = d.pins.map(p => {
      if (!ids.has(p.tripId) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(p.at) || !Number.isFinite(p.lat) || !Number.isFinite(p.lng)) throw new Error('pin');
      return { ...p, photos: p.photos.map(u => {
        const m = /^data:(image\/[\w+.-]+);base64,(.*)$/.exec(u);
        if (!m) throw new Error('photo');
        return new Blob([Uint8Array.from(atob(m[2]), c => c.charCodeAt(0))], { type: m[1] });
      }) };
    });
  } catch (err) { console.error(err); return toast('여행핀 백업 파일이 아니에요.'); }
  if (!await save((t, s) => { d.trips.forEach(x => t.put(x)); ps.forEach(p => s.put(p)); })) return;
  await loadAll();
  $('setDlg').close();
  render();
  fit();
  toast(`핀 ${ps.length}개를 가져왔어요.`);
};

/* ---------- 시작 ---------- */
async function loadAll() {
  [trips, pins] = await Promise.all([all('trips'), all('pins')]);
  trips.sort((a, b) => a.created - b.created);
  trip = trips.find(t => t.id === conf.get('trip')) || trips.at(-1) || null;
}
(async () => {
  try { db = await openDb(); await loadAll(); }
  catch (e) { console.error(e); return mapMsg('이 브라우저에서는 기록을 저장할 수 없어요. 비공개 모드를 끄고 다시 열어 주세요.'); }
  const days = calcDays();
  if (days.some(d => d.date === nowLocal().slice(0, 10))) day = nowLocal().slice(0, 10);
  render();
  loadMap();
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(console.error);
})();
