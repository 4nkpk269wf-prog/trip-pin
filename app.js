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
let openDay = null; // '날짜 추가'로 골랐지만 아직 핀이 없는 날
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
const dayLabel = (s, year) => `${year ? s.slice(0, 4) + '년 ' : ''}${+s.slice(5, 7)}월 ${+s.slice(8, 10)}일 (${'일월화수목금토'[new Date(dayNo(s) * 864e5).getUTCDay()]})`;

function calcDays() {
  const by = new Map();
  pins.filter(p => p.tripId === trip?.id)
    .sort((a, b) => a.at.localeCompare(b.at) || a.created - b.created)
    .forEach(p => { const d = p.at.slice(0, 10); by.has(d) ? by.get(d).push(p) : by.set(d, [p]); });
  if (openDay && !by.has(openDay)) by.set(openDay, []);
  const rows = [...by].sort((a, b) => a[0].localeCompare(b[0])), first = rows[0]?.[0];
  return rows.map(([date, list]) => {
    let dist = 0, walk = 0;
    const legs = list.slice(1).map((p, i) => {
      const m = meters(list[i], p);
      const mode = p.leg?.from === list[i].id ? (p.leg.mode === 'walk' ? 'walk' : 'ride') : m <= WALK_LIMIT ? 'walk' : 'ride';
      dist += m;
      if (mode === 'walk') walk += m;
      return { m, mode, from: list[i].id };
    });
    const est = Math.round(walk * DETOUR / stride());
    const real = trip?.steps?.[date];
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
  $('days').innerHTML = (days.length ? `<button data-day="all" aria-pressed="${day === 'all'}">전체</button>` : '') +
    days.map(d => `<button data-day="${d.date}" aria-pressed="${day === d.date}">${d.n}일차 ${+d.date.slice(5, 7)}/${+d.date.slice(8)}</button>`).join('') +
    '<button data-add>+ 날짜 추가</button>';

  urls.forEach(URL.revokeObjectURL);
  urls = [];
  const src = b => { const u = URL.createObjectURL(b); urls.push(u); return u; };
  $('list').innerHTML = shown.map(d =>
    `<h3><span>${dayLabel(d.date, true)}</span>${d.list.length ? `<button class="redate" data-date="${d.date}">날짜 변경</button>` : ''}</h3>` + (d.list.length ? '' : '<div class="empty"><p>이날 다녀온 곳을 순서대로 넣어 보세요.<br>핀 찍기를 누르고 장소를 검색하면 됩니다.</p></div>') + d.list.map((p, i) => {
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
    `<div class="empty"><p>첫 목적지에 도착하면 핀을 찍어 보세요.<br>다음 핀부터 붉은 선으로 이어집니다.</p><button id="past">지난 여행 기록하기</button> ${pins.length ? '' : '<button id="demo">도쿄 예시로 둘러보기</button>'}</div>`;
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
// 고른 핀을 목록에 가리지 않는 영역의 가운데로 옮기며 확대 (이미 더 확대해 보고 있으면 그대로)
const PIN_ZOOM = 16;
function focus(p) {
  map.flyTo({ center: [p.lng, p.lat], zoom: Math.max(map.getZoom(), PIN_ZOOM), offset: wide() ? [200, 0] : [0, -innerHeight * .18], duration: 900 });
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
  else if (day !== 'all' && day !== nowLocal().slice(0, 10)) {
    // 오늘이 아닌 날을 기록하는 중이면 현재 위치 대신 그 여행의 마지막 핀 근처에서 시작
    const days = calcDays(), last = days.find(d => d.date === day)?.list.at(-1) || days.filter(d => d.date < day).at(-1)?.list.at(-1) || days.flatMap(d => d.list).at(-1);
    want.moved = true;
    if (last) map?.jumpTo({ center: [last.lng, last.lat], zoom: Math.max(map.getZoom(), 14) });
    $('placeMsg').textContent = `${dayLabel(day)}에 넣을 곳을 검색하거나 지도를 움직여 맞춰 주세요.`;
  } else gps(want);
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

/* ---------- 주변 검색: 이미 쓰고 있는 지도 조각(OpenFreeMap) 속 가게 정보 ----------
   검색어는 기기 안에서만 비교함. 밖으로는 지도를 볼 때와 똑같은 지도 조각 요청만 나감 */
// 한국어 | 영어 | 현지어, 다른 표기
const BRANDS = `이치란|Ichiran|一蘭
잇푸도|Ippudo|一風堂
아후리|Afuri|阿夫利
규카츠 모토무라|Gyukatsu Motomura|牛かつもと村|모토무라
스키야|Sukiya|すき家
요시노야|Yoshinoya|吉野家
마츠야|Matsuya|松屋
스시로|Sushiro|スシロー
쿠라스시|Kura Sushi|くら寿司
하마스시|Hama Sushi|はま寿司
마루가메 제면|Marugame Seimen|丸亀製麺|마루가메
코코이찌방야|CoCo Ichibanya|CoCo壱番屋|코코이치방야|코코이찌
토리키조쿠|Torikizoku|鳥貴族
사이제리야|Saizeriya|サイゼリヤ
가스토|Gusto|ガスト
모스버거|MOS Burger|モスバーガー
맥도날드|McDonald's|マクドナルド|맥날
버거킹|Burger King|バーガーキング
케이에프씨|KFC|ケンタッキー|켄터키
서브웨이|Subway|サブウェイ
스타벅스|Starbucks|スターバックス|스벅
블루보틀|Blue Bottle|ブルーボトル
도토루|Doutor|ドトール
털리스|Tully's|タリーズ
코메다 커피|Komeda|コメダ珈琲|코메다
퍼센트 커피|% Arabica|アラビカ京都|응커피
세븐일레븐|7-Eleven|セブン-イレブン|세븐 일레븐
패밀리마트|FamilyMart|ファミリーマート|훼미리마트
로손|Lawson|ローソン|로슨
미니스톱|Ministop|ミニストップ
돈키호테|Don Quijote|ドン・キホーテ|동키호테
마츠모토키요시|Matsumoto Kiyoshi|マツモトキヨシ|마쓰모토키요시
선드럭|Sundrug|サンドラッグ
웰시아|Welcia|ウエルシア
다이소|Daiso|ダイソー
세리아|Seria|セリア
무인양품|MUJI|無印良品|무지
유니클로|UNIQLO|ユニクロ
지유|GU|ジーユー
로프트|Loft|ロフト
핸즈|Hands|ハンズ|도큐핸즈
빅카메라|Bic Camera|ビックカメラ|비꾸카메라
요도바시 카메라|Yodobashi|ヨドバシ|요도바시
애니메이트|animate|アニメイト
만다라케|Mandarake|まんだらけ
북오프|Book Off|ブックオフ
디즈니 스토어|Disney Store|ディズニーストア
닌텐도|Nintendo|ニンテンドー
포켓몬 센터|Pokémon Center|ポケモンセンター
파르코|PARCO|パルコ
루미네|Lumine|ルミネ
이세탄|Isetan|伊勢丹
다이마루|Daimaru|大丸
다카시마야|Takashimaya|高島屋|타카시마야
한큐 백화점|Hankyu|阪急百貨店
토호 시네마|TOHO Cinemas|TOHOシネマズ
토요코인|Toyoko Inn|東横イン|토요코 인
아파 호텔|APA Hotel|アパホテル|아파호텔
도미인|Dormy Inn|ドーミーイン|도미 인`.split('\n').map(s => s.split('|'));
// 종류로 찾기: 지도 데이터의 분류 이름
const KINDS = Object.fromEntries(`편의점=convenience
카페,커피,커피숍=cafe
식당,음식점,맛집=restaurant
패스트푸드=fast_food
술집,이자카야=pub,bar
빵집,베이커리=bakery
마트,슈퍼,슈퍼마켓=supermarket
백화점=department_store
약국,드럭스토어=pharmacy,chemist
병원=hospital,clinic
은행=bank
현금인출기,atm=atm
화장실=toilets
호텔,숙소=hotel,hostel,guest_house
주차장=parking
공원=park
박물관,미술관=museum,gallery
서점,책방=books
우체국=post_office
경찰서,파출소=police
코인빨래방,빨래방=laundry
흡연실,흡연구역=smoking_area`.split('\n').flatMap(s => { const [k, v] = s.split('='); return k.split(',').map(x => [x, { label: k.split(',')[0], sub: v.split(',') }]); }));

const plain = s => String(s ?? '').normalize('NFKC').toLowerCase().replace(/[\s·・'’.\-‐–ー_&]/g, '');
// '이치란 시부야' → 이치란 + 나머지 '시부야'
function splitBrand(q) {
  const w = q.split(/\s+/), is = part => { const t = plain(part.join('')), u = t.replace(/(라멘|커피|카페|점)$/, ''); return BRANDS.find(b => b.some(n => plain(n) === t || plain(n) === u)); };
  for (let k = w.length; k; k--) {
    let b = is(w.slice(0, k));
    if (b) return { b, rest: w.slice(k).join(' ') };
    b = is(w.slice(-k));
    if (b) return { b, rest: w.slice(0, -k).join(' ') };
  }
  return null;
}

// 현지어 가게 이름이 사전과 똑같으면 한국어로
const koBrand = s => BRANDS.find(b => b.some(n => plain(n) === plain(s)))?.[0];

// 지도 조각(MVT, protobuf)에서 장소 층의 점만 읽음
const POI_KEYS = new Set(['name', 'name:ko', 'name:en', 'name:ja', 'name_int', 'name:ja-Latn', 'subclass']);
function readPoi(buf, tx, ty, z) {
  const B = new Uint8Array(buf), dec = new TextDecoder(), out = [];
  const varint = c => { let v = 0, m = 1, b; do { if (c.i >= c.end) throw new Error('tile'); b = B[c.i++]; v += (b & 127) * m; m *= 128; } while (b > 127); return v; };
  const each = (i, end, f) => {
    const c = { i, end };
    while (c.i < end) {
      const t = varint(c), wire = t & 7, tag = Math.floor(t / 8);
      if (wire === 2) { const n = varint(c); if (c.i + n > end) throw new Error('tile'); f(tag, c.i, c.i + n); c.i += n; }
      else if (wire === 0) f(tag, varint(c));
      else if (wire === 1) c.i += 8;
      else if (wire === 5) c.i += 4;
      else throw new Error('tile');
    }
  };
  const ints = (i, end) => { const c = { i, end }, a = []; while (c.i < end) a.push(varint(c)); return a; };
  const str = (i, end) => dec.decode(B.subarray(i, end));
  each(0, B.length, (tag, i, end) => {
    if (tag !== 3) return;
    let name = '', extent = 4096;
    const keys = [], vals = [], feats = [];
    each(i, end, (t, a, b) => {
      if (t === 1) name = str(a, b);
      else if (t === 2) feats.push([a, b]);
      else if (t === 3) keys.push(str(a, b));
      else if (t === 4) vals.push([a, b]);
      else if (t === 5) extent = a;
    });
    if (name !== 'poi') return;
    const val = n => { let s = ''; if (vals[n]) each(...vals[n], (t, a, b) => { if (t === 1) s = str(a, b); }); return s; };
    for (const [a, b] of feats) {
      let tags = [], geo = [], type = 0;
      each(a, b, (t, x, y) => { if (t === 2) tags = ints(x, y); else if (t === 3) type = x; else if (t === 4) geo = ints(x, y); });
      if (type !== 1 || geo.length < 3) continue;
      const un = v => v % 2 ? -(v + 1) / 2 : v / 2, x = un(geo[1]), y = un(geo[2]);
      if (x < 0 || y < 0 || x >= extent || y >= extent) continue; // 옆 조각과 겹치는 가장자리
      const p = {};
      for (let k = 0; k + 1 < tags.length; k += 2) if (POI_KEYS.has(keys[tags[k]])) p[keys[tags[k]]] = val(tags[k + 1]);
      const n = 2 ** z;
      out.push({ p, lng: (tx + x / extent) / n * 360 - 180, lat: Math.atan(Math.sinh(Math.PI * (1 - 2 * (ty + y / extent) / n))) * 180 / Math.PI });
    }
  });
  return out;
}
const poiTiles = new Map();
async function nearPois(c) {
  const url = map?.getSource('openmaptiles')?.tiles?.[0], z = 14, n = 2 ** z;
  if (!url) return [];
  const X = Math.floor((c.lng + 180) / 360 * n), r = c.lat * Math.PI / 180, Y = Math.floor((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2 * n), jobs = [];
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
    const x = (X + dx + n) % n, y = Y + dy, u = url.replace('{z}', z).replace('{x}', x).replace('{y}', y);
    if (y < 0 || y >= n) continue;
    if (!poiTiles.has(u)) {
      poiTiles.set(u, fetch(u, { signal: AbortSignal.timeout?.(12000) }).then(async res => {
        if (res.status === 204 || res.status === 404) return [];
        if (!res.ok) throw new Error('tile ' + res.status);
        return readPoi(await res.arrayBuffer(), x, y, z);
      }));
      if (poiTiles.size > 27) poiTiles.delete(poiTiles.keys().next().value);
    }
    jobs.push(poiTiles.get(u).catch(e => { poiTiles.delete(u); console.warn('near', e.message); return []; }));
  }
  return (await Promise.all(jobs)).flat();
}
const NEAR_M = 3000;
async function findNear(q, brand) {
  if (!map) return [];
  const c = map.getCenter(), kind = KINDS[plain(q).replace(/^(근처|주변|가까운)|(근처|주변)$/g, '')];
  const names = brand ? brand : [q];
  // GU처럼 짧은 영문은 단어 전체가 같을 때만 (guest 등과 섞이지 않게)
  const tests = names.map(n => { const t = plain(n); return /^[a-z0-9%]{1,4}$/.test(t) ? s => s.normalize('NFKC').toLowerCase().split(/[^a-z0-9%]+/).includes(t) : s => plain(s).includes(t); });
  if (!kind && plain(q).length < 2) return [];
  const out = [];
  for (const { p, lat, lng } of await nearPois(c)) {
    const { subclass, ...ns } = p, d = meters(c, { lat, lng });
    if (d > NEAR_M || !(kind ? kind.sub.includes(subclass) : subclass !== 'bus_stop' && Object.values(ns).some(s => tests.some(t => t(s))))) continue;
    const local = p.name || p['name:en'] || '', name = p['name:ko'] || (brand ? brand[0] : koBrand(local) || local) || kind?.label;
    if (name) out.push({ lat, lng, d, name, addr: name === local ? (p['name:en'] && p['name:en'] !== local ? p['name:en'] : '지도 속 장소') : local || '지도 속 장소' });
  }
  out.sort((a, b) => a.d - b.d);
  // 같은 가게가 두 번 등록된 경우 하나만
  return out.filter((p, i) => !out.slice(0, i).some(x => x.name === p.name && x.addr === p.addr && meters(x, p) < 30)).slice(0, 20);
}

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
  const list = (await res.json()).map(p => ({ lat: +p.lat, lng: +p.lon, name: (p.name || p.display_name.split(',')[0]).split(';')[0], addr: p.display_name }))
    .filter(p => Number.isFinite(p.lat) && Number.isFinite(p.lng));
  found.set(u.href, list);
  return list;
}
// 한국어 이름은 띄어쓰기가 다르면 못 찾음 (우에노공원/우에노 공원, 도쿄 타워/도쿄타워) → 없으면 바꿔서 다시
async function findLoose(q) {
  const tail = /^(\S+?)(타워|공원|시장|거리|신사|신궁|박물관|미술관|수족관|동물원|식물원|전망대|온천|호텔|백화점|공항|해변|대교|스튜디오|랜드|성당|궁전|광장)$/;
  for (const v of new Set([q, /[가-힣]/.test(q) ? q.replace(/\s+/g, '') : q, q.replace(tail, '$1 $2')])) {
    const list = await askNominatim(v);
    if (list.length) return list;
  }
  return [];
}
async function findPlaces(q) {
  const base = q.endsWith('역') ? q.slice(0, -1).trim() : '';
  if (!base) return findLoose(q);
  // 지도에는 역 이름이 '시부야'처럼 '역' 없이 등록된 곳이 많아 역만 따로 먼저 찾음
  const word = base.split(/\s+/).at(-1), out = [];
  for (const p of await askNominatim('[railway=station] ' + base)) {
    if (!p.name.includes(word)) continue;
    const name = p.name.endsWith('역') ? p.name : p.name + '역';
    if (!out.some(x => x.name === name && meters(x, p) < 1000)) out.push({ ...p, name }); // 노선별 중복 제거
  }
  out.sort((x, y) => (y.name === word + '역') - (x.name === word + '역')); // 이름이 똑같은 역 먼저
  for (const p of out.length ? await askNominatim(q) : await findLoose(q)) if (!out.some(x => x.name === p.name && meters(x, p) < 1000)) out.push(p);
  return out;
}
async function runFind(q, wide) {
  const want = placing;
  if (!q || finding) return;
  finding = true;
  $('find').blur();
  $('hits').innerHTML = '<p>찾는 중…</p>';
  let html, near = [], loose = [];
  try {
    const c = map?.getCenter(), hit = splitBrand(q);
    // 역 이름과 '이치란 신주쿠'처럼 지역이 붙은 말은 넓은 검색으로, 나머지는 주변부터
    if (!wide && !q.endsWith('역')) near = hit?.rest ? [] : await findNear(q, hit?.b);
    let list = near;
    if (!near.length) {
      try {
        if (hit) {
          list = (await findLoose([hit.b[1], hit.rest].filter(Boolean).join(' '))).map(p => ({ ...p, name: koBrand(p.name) || p.name }));
          if (c) list.sort((x, y) => meters(c, x) - meters(c, y));
        }
        if (!list.length) list = await findPlaces(q);
      } catch (e) {
        if (!hit?.rest) throw e;
        console.error(e);
      }
      if (!list.length && hit?.rest) list = loose = await findNear(hit.b[0], hit.b);
    }
    const row = p => `<button type="button" data-lat="${p.lat}" data-lng="${p.lng}" data-name="${esc(p.name.slice(0, 60))}">${esc(p.name)}<span>${c ? fmtM(meters(c, p)) + ' · ' : ''}${esc(p.addr)}</span></button>`;
    html = (near.length ? '<p>지도 가운데에서 가까운 순서예요.</p>' : loose.length ? `<p>'${esc(hit.rest)}'에서는 못 찾았어요. 지금 지도 주변의 결과예요.</p>` : '')
      + list.map(row).join('')
      + (near.length ? `<button type="button" data-wide="${esc(q)}">더 넓은 곳에서 찾기</button>` : '')
      || '<p>찾는 곳이 없어요. 가게라면 지도를 그 동네로 옮긴 뒤 다시 검색하거나, 영어나 현지어로 검색해 보세요.</p>';
  } catch (err) { console.error(err); html = '<p>검색하지 못했어요. 인터넷 연결을 확인하고 다시 눌러 주세요.</p>'; }
  finding = false;
  if (placing === want) { $('hits').innerHTML = html; $('hits').scrollTop = 0; }
}
$('findForm').onsubmit = e => { e.preventDefault(); runFind($('find').value.trim()); };
$('hits').onclick = e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.wide) return runFind(b.dataset.wide, true);
  const pos = { lat: +b.dataset.lat, lng: +b.dataset.lng };
  Object.assign(placing, { pos, name: b.dataset.name, moved: true });
  $('hits').innerHTML = '';
  map?.jumpTo({ center: [pos.lng, pos.lat], zoom: 16 });
  $('placeOk').disabled = false;
  $('placeMsg').textContent = `${b.dataset.name} 위치예요.` + (map ? ' 지도를 움직여 더 맞출 수 있어요.' : '');
};

/* ---------- 핀 입력 ---------- */
let edit = null; // {pin, pos, photos, urls}
// 새 핀의 시간: 오늘은 지금, 다른 날은 그날 마지막 핀 1시간 뒤(첫 핀은 10시)
function nextAt() {
  const now = nowLocal();
  if (day === 'all' || day === now.slice(0, 10)) return now;
  const last = calcDays().find(d => d.date === day)?.list.at(-1)?.at.slice(11, 16);
  if (!last) return day + 'T10:00';
  return day + 'T' + (last < '23:00' ? pad(+last.slice(0, 2) + 1) + last.slice(2) : '23:59');
}
function openPin(pin, pos, name) {
  edit = { pin, pos, photos: [...(pin?.photos || [])], urls: [], busy: 0 };
  $('pinTitle').textContent = pin ? '핀 수정' : '새 핀';
  $('pName').value = pin?.name || name || '';
  $('pNote').value = pin?.note || '';
  $('pAt').value = pin?.at || nextAt();
  $('pLate').hidden = !!pin || (!name && $('pAt').value.slice(0, 10) === nowLocal().slice(0, 10));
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
async function addPhotos(files) {
  const cur = edit;
  cur.busy++;
  $('pSave').disabled = true;
  drawPhotos();
  for (const f of files) {
    try { cur.photos.push(await shrink(f)); } catch { toast(`${f.name} 사진은 열 수 없어요.`); }
  }
  cur.busy--;
  if (edit === cur) { $('pSave').disabled = cur.busy > 0; drawPhotos(); }
}
$('pFile').onchange = e => {
  const files = [...e.target.files];
  e.target.value = '';
  addPhotos(files);
};
// 사진 파일 끌어다 놓기: 열린 핀 입력창, 또는 목록의 핀 위
let innerDrag = false; // 앱 안의 사진을 끄는 경우는 제외
const dropSpot = e => $('pinDlg').open ? $('pinDlg') : document.querySelector('dialog[open]') ? null : e.target.closest?.('.pin');
const markDrop = el => {
  document.querySelectorAll('.drop').forEach(x => x !== el && x.classList.remove('drop'));
  el?.classList.add('drop');
};
const hasFiles = e => !innerDrag && [...(e.dataTransfer?.types || [])].includes('Files');
addEventListener('dragstart', () => { innerDrag = true; });
addEventListener('dragend', () => { innerDrag = false; });
addEventListener('dragover', e => {
  if (!hasFiles(e)) return;
  e.preventDefault(); // 막지 않으면 브라우저가 사진을 열면서 앱을 벗어남
  const el = dropSpot(e);
  e.dataTransfer.dropEffect = el ? 'copy' : 'none';
  markDrop(el);
});
addEventListener('dragleave', e => { if (!e.relatedTarget) markDrop(null); });
addEventListener('drop', e => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  markDrop(null);
  const el = dropSpot(e), files = [...e.dataTransfer.files].filter(f => f.type.startsWith('image/') || /\.hei[cf]$/i.test(f.name));
  if (!el) return;
  if (!files.length) return toast('사진 파일만 넣을 수 있어요.');
  if (el !== $('pinDlg')) openPin(pins.find(p => p.id === el.dataset.id));
  addPhotos(files);
});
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
// 날짜 고르기: from이 없으면 새 날짜 추가, 있으면 그날 기록 전체를 다른 날짜로 옮김
let dateFrom = null;
function openDate(from = null) {
  dateFrom = from;
  $('dateTitle').textContent = from ? '날짜 변경' : '날짜 추가';
  $('dateHelp').textContent = from ? `${dayLabel(from, true)}의 핀을 모두 고른 날짜로 옮깁니다. 시간은 그대로예요.` : '다녀온 날짜를 골라 주세요. 오래전 여행도 괜찮아요.';
  $('dVal').value = from || (day !== 'all' ? day : nowLocal().slice(0, 10));
  $('dateDlg').showModal();
}
$('dateForm').onsubmit = async e => {
  e.preventDefault();
  const to = $('dVal').value, from = dateFrom;
  if (!/^\d{4}-\d\d-\d\d$/.test(to)) return toast('날짜를 다시 골라 주세요.');
  if (from && to !== from) {
    const moved = pins.filter(p => p.tripId === trip.id && p.at.slice(0, 10) === from).map(p => ({ ...p, at: to + p.at.slice(10) }));
    const steps = { ...trip.steps };
    if (steps[from] != null) { steps[to] ??= steps[from]; delete steps[from]; }
    const next = { ...trip, steps };
    if (!await save((t, s) => { t.put(next); moved.forEach(p => s.put(p)); })) return;
    trips[trips.indexOf(trip)] = next;
    trip = next;
    moved.forEach(p => { pins[pins.findIndex(x => x.id === p.id)] = p; });
    toast(`핀 ${moved.length}개를 ${dayLabel(to)}로 옮겼어요.`);
  }
  if (!from) openDay = to;
  else if (openDay === from) openDay = null;
  $('dateDlg').close();
  day = to;
  active = null;
  render();
  $('list').scrollTop = 0;
  document.querySelector('#days [aria-pressed=true]')?.scrollIntoView({ inline: 'center', block: 'nearest' });
  fit();
};
$('days').onclick = e => {
  if (e.target.closest('[data-add]')) return openDate();
  const b = e.target.closest('[data-day]');
  if (b) { day = b.dataset.day; active = null; render(); $('list').scrollTop = 0; fit(); }
};
$('list').onclick = async e => {
  if (e.target.id === 'demo') return demo();
  if (e.target.id === 'past') return openDate();
  const b = e.target.closest('button'), id = e.target.closest('.pin')?.dataset.id;
  if (!b) return;
  if (b.className === 'redate') openDate(b.dataset.date);
  else if (b.className === 'go') select(id, true);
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
function useTrip(t) { openDay = null; trip = t; day = 'all'; active = null; conf.set('trip', t?.id || ''); render(); fit(); }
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
// 백업 파일은 믿을 수 없는 입력: 아는 항목만 형식을 확인해 새로 만들고 나머지는 버림
function readBackup(d) {
  const need = (ok, what) => { if (!ok) throw new Error('backup: ' + what); };
  const id = v => { need(typeof v === 'string' && /^[a-z0-9]{1,40}$/i.test(v), 'id'); return v; };
  const text = (v, max) => { need(typeof v === 'string', 'text'); return v.slice(0, max); };
  const num = (v, lo, hi) => { need(typeof v === 'number' && v >= lo && v <= hi, 'number'); return v; };
  need(d?.app === 'trip-pin' && Array.isArray(d.trips) && Array.isArray(d.pins), 'format');
  const ts = d.trips.map(t => ({
    id: id(t.id), name: text(t.name, 40), created: num(t.created, 0, 1e15),
    steps: Object.fromEntries(Object.entries(t.steps || {}).filter(([k, v]) => /^\d{4}-\d\d-\d\d$/.test(k) && Number.isInteger(v) && v >= 0 && v < 1e7)),
  }));
  const ids = new Set(ts.map(t => t.id));
  const ps = d.pins.map(p => {
    need(ids.has(p.tripId) && typeof p.at === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(p.at) && Array.isArray(p.photos), 'pin');
    const out = {
      id: id(p.id), tripId: p.tripId, created: num(p.created, 0, 1e15), at: p.at, lat: num(p.lat, -90, 90), lng: num(p.lng, -180, 180),
      name: text(p.name, 60), note: text(p.note, 2000),
      photos: p.photos.map(u => {
        const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]*)$/.exec(u);
        need(m, 'photo');
        return new Blob([Uint8Array.from(atob(m[2]), c => c.charCodeAt(0))], { type: m[1] });
      }),
    };
    if (p.leg && (p.leg.mode === 'walk' || p.leg.mode === 'ride')) out.leg = { from: id(p.leg.from), mode: p.leg.mode };
    return out;
  });
  return { ts, ps };
}
$('imp').onclick = () => $('impFile').click();
$('impFile').onchange = async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  let ts, ps;
  try { ({ ts, ps } = readBackup(JSON.parse(await f.text())));
  } catch (err) { console.error(err); return toast('여행핀 백업 파일이 아니에요.'); }
  if (!await save((t, s) => { ts.forEach(x => t.put(x)); ps.forEach(p => s.put(p)); })) return;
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
