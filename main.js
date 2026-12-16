import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { createCity } from './city.js';

/* ==========================================================================
   Constants & helpers
   ========================================================================== */

const DONG_URL = './data/goyang-dongs.geojson';
const BOUNDS_URL = './data/goyang-bounds.geojson';

const GU_META = [
  { code: '41281', name: '덕양구', color: '#4da3ff' },
  { code: '41285', name: '일산동구', color: '#ffb454' },
  { code: '41287', name: '일산서구', color: '#45d6a8' },
];
const GU_BY_CODE = new Map(GU_META.map((g) => [g.code, g]));

// Local equirectangular projection (1 world unit = 1 km). Must match
// scripts/build_data.py so the label anchor points line up with the polygons.
const LAT0 = 37.655;
const LON0 = 126.86;
const KM_PER_LAT = 110.574;
const KM_PER_LON = 111.320 * Math.cos((LAT0 * Math.PI) / 180);

// Camera framing presets: az = clockwise from south (camera → target),
// polar = angle from straight up (smaller = more top-down).
const HOME_LANDSCAPE = { az: 0.24, polar: 0.82 };
const HOME_PORTRAIT = { az: -1.3, polar: 0.9 };

// Column height (km) per height mode. "area" scales with sqrt(area).
const HEIGHT_FN = {
  area: (areaKm2) => 0.34 + Math.sqrt(areaKm2) * 0.48,
  uniform: () => 0.72,
};

const LIFT_HOVER = 0.14;
const LIFT_SELECTED = 0.32;
const REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const WHITE = new THREE.Color('#ffffff');

const $ = (id) => document.getElementById(id);
const dom = {
  app: $('app'),
  stage: $('stage'),
  host: $('canvasHost'),
  labels: $('labels'),
  loader: $('loader'),
  loaderText: $('loaderText'),
  menuBtn: $('menuBtn'),
  drawerClose: $('drawerClose'),
  drawerBackdrop: $('drawerBackdrop'),
  sidebar: $('sidebar'),
  toolbar: document.querySelector('.toolbar'),
  enterCityBtn: $('enterCityBtn'),
  resetBtn: $('resetBtn'),
  rotateBtn: $('rotateBtn'),
  segBtns: Array.from(document.querySelectorAll('.seg-btn')),
  detailCard: $('detailCard'),
  detailClose: $('detailClose'),
  detailGu: $('detailGu'),
  detailName: $('detailName'),
  detailArea: $('detailArea'),
  detailRank: $('detailRank'),
  detailShare: $('detailShare'),
  detailMeter: $('detailMeter'),
  detailCaption: $('detailCaption'),
  detailCityBtn: $('detailCityBtn'),
  tooltip: $('tooltip'),
  ttGu: $('ttGu'),
  ttName: $('ttName'),
  ttArea: $('ttArea'),
  statDong: $('statDong'),
  statArea: $('statArea'),
  legend: $('legend'),
  dongList: $('dongList'),
};

const state = {
  dongsGeo: [],
  boundsGeo: [],
  dongs: [],
  byCode: new Map(),
  totalArea: 0,
  maxAreaDong: null,
  maxTop: 2.5,
  center: { x: 0, z: 0 },
  rawBox: null,
  cityBox: null,
  hovered: null,
  selected: null,
  heightMode: 'area',
  userInteracted: false,
  flight: null,
  pointer: { clientX: 0, clientY: 0, inside: false, dirty: false },
  viewW: 1,
  viewH: 1,
  ready: false,
  mode: 'map',
};

let renderer;
let scene;
let camera;
let controls;
let raycaster;
let pointerNdc;

const dongMeshes = [];
const desktopQuery = window.matchMedia('(min-width: 1024px)');
const _v = new THREE.Vector3();
const _placed = [];

function proj([lon, lat]) {
  return [(lon - LON0) * KM_PER_LON, -(lat - LAT0) * KM_PER_LAT]; // x: east, z: south
}

function world([lon, lat]) {
  const [x, z] = proj([lon, lat]);
  return [x - state.center.x, z - state.center.z];
}

function eachCoord(coords, fn) {
  if (typeof coords[0] === 'number') {
    fn(coords);
    return;
  }
  for (let i = 0; i < coords.length; i++) eachCoord(coords[i], fn);
}

async function fetchJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
  return res.json();
}

/* ==========================================================================
   Boot
   ========================================================================== */

async function init() {
  try {
    const [dongFc, boundsFc] = await Promise.all([fetchJSON(DONG_URL), fetchJSON(BOUNDS_URL)]);
    state.dongsGeo = dongFc.features || [];
    state.boundsGeo = boundsFc.features || [];
    if (!state.dongsGeo.length) throw new Error('행정동 데이터가 비어 있습니다.');
  } catch (err) {
    console.error('[goyang-3d] data load failed', err);
    showError(
      location.protocol === 'file:'
        ? '지도 데이터를 불러오지 못했어요.\n파일을 직접 연 경우 로컬 서버(예: python -m http.server 8000)나\nGitHub Pages 주소로 열어 주세요.'
        : '지도 데이터를 불러오지 못했어요.\n인터넷 연결을 확인한 뒤 새로고침해 주세요.'
    );
    return;
  }

  try {
    setupScene();
  } catch (err) {
    console.error('[goyang-3d] WebGL init failed', err);
    showError('이 브라우저에서 WebGL을 시작하지 못했어요.\n하드웨어 가속을 켜거나 다른 브라우저에서 열어 주세요.');
    return;
  }

  prepareData();
  buildWorld();
  setupUI();
  bindEvents();

  resize();
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(resize).observe(dom.stage);
  }
  window.addEventListener('resize', resize);

  state.ready = true;
  dom.app.classList.add('is-ready');
  requestAnimationFrame(tick);

  if (location.hostname === '127.0.0.1' || location.hostname === 'localhost') {
    window.__goyang = {
      state,
      get camera() { return camera; },
      get controls() { return controls; },
      homeView,
      flyToDongs,
      entriesForDongs,
      fitRegion,
    };
  }
}

function showError(message) {
  dom.loader.classList.add('is-error');
  dom.loaderText.textContent = message;
  dom.app.classList.remove('is-ready');
}

/* ==========================================================================
   Scene
   ========================================================================== */

function setupScene() {
  renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(0x000000, 0);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.06;
  dom.host.appendChild(renderer.domElement);

  scene = new THREE.Scene();

  camera = new THREE.PerspectiveCamera(34, 1, 0.5, 600);
  camera.position.set(4, 28, 40);

  // Soft studio reflections for the PBR materials.
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.36;
  pmrem.dispose();

  // Lighting: warm key (casts shadows), cool fill, subtle warm rim.
  scene.add(new THREE.HemisphereLight(0xbfd9ff, 0x0a1020, 0.55));

  const key = new THREE.DirectionalLight(0xfff4e6, 2.35);
  key.position.set(-15, 30, 17);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.left = -26;
  key.shadow.camera.right = 26;
  key.shadow.camera.top = 26;
  key.shadow.camera.bottom = -26;
  key.shadow.camera.near = 4;
  key.shadow.camera.far = 90;
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.035;
  scene.add(key);
  scene.add(key.target);

  const fill = new THREE.DirectionalLight(0x7fb2ff, 0.6);
  fill.position.set(20, 12, -14);
  scene.add(fill);

  const rim = new THREE.DirectionalLight(0xffc48a, 0.32);
  rim.position.set(4, 8, -22);
  scene.add(rim);

  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.07;
  controls.rotateSpeed = 0.62;
  controls.zoomSpeed = 0.85;
  controls.panSpeed = 0.8;
  controls.screenSpacePanning = false;
  controls.minDistance = 4.5;
  controls.maxDistance = 120;
  controls.minPolarAngle = 0.14;
  controls.maxPolarAngle = THREE.MathUtils.degToRad(82);
  controls.autoRotateSpeed = 0.55;
  controls.target.set(0, 0.4, 0);

  raycaster = new THREE.Raycaster();
  pointerNdc = new THREE.Vector2();
}

/* ==========================================================================
   Data preparation
   ========================================================================== */

function computeCenter(features) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const f of features) {
    if (!f.geometry) continue;
    eachCoord(f.geometry.coordinates, (c) => {
      const [x, z] = proj(c);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    });
  }
  state.rawBox = { minX, maxX, minZ, maxZ };
  state.center = { x: (minX + maxX) / 2, z: (minZ + maxZ) / 2 };
}

function prepareData() {
  computeCenter(state.dongsGeo);
  const { x: cx, z: cz } = state.center;
  const guBoxes = new Map();
  for (const gu of GU_META) {
    guBoxes.set(gu.code, { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity });
  }

  let total = 0;
  let maxTop = 0;

  for (const f of state.dongsGeo) {
    const p = f.properties || {};
    const gu = GU_BY_CODE.get(p.guCode);
    if (!gu || !f.geometry) continue;

    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    let sumX = 0;
    let sumZ = 0;
    let n = 0;
    const vertices = [];

    eachCoord(f.geometry.coordinates, (c) => {
      const [wx, wz] = world(c);
      if (wx < minX) minX = wx;
      if (wx > maxX) maxX = wx;
      if (wz < minZ) minZ = wz;
      if (wz > maxZ) maxZ = wz;
      sumX += wx;
      sumZ += wz;
      n += 1;
      vertices.push({ x: wx, z: wz });
    });

    let ax;
    let az;
    if (Array.isArray(p.center) && p.center.length === 2) {
      [ax, az] = world(p.center);
    } else {
      ax = sumX / Math.max(1, n);
      az = sumZ / Math.max(1, n);
    }

    const areaKm2 = Number(p.areaKm2) || 0;
    const baseHeight = HEIGHT_FN.area(Math.max(0.05, areaKm2));

    const d = {
      code: String(p.code),
      name: String(p.name || '이름 없음'),
      gu: gu.name,
      guCode: gu.code,
      guColorHex: gu.color,
      guColor: new THREE.Color(gu.color),
      areaKm2,
      geometry: f.geometry,
      bbox: { minX, maxX, minZ, maxZ },
      vertices,
      worldX: ax,
      worldZ: az,
      baseHeight,
      rank: 0,
      listEl: null,
      labelEl: null,
      mesh: null,
      capMat: null,
      sideMat: null,
      capBase: null,
      labelW: 44,
      labelH: 18,
      hoverT: 0,
      selectedT: 0,
      lift: 0,
      scaleTarget: 1,
      growDelay: 0,
    };

    state.dongs.push(d);
    state.byCode.set(d.code, d);

    const gb = guBoxes.get(gu.code);
    gb.minX = Math.min(gb.minX, minX);
    gb.maxX = Math.max(gb.maxX, maxX);
    gb.minZ = Math.min(gb.minZ, minZ);
    gb.maxZ = Math.max(gb.maxZ, maxZ);

    total += areaKm2;
    maxTop = Math.max(maxTop, baseHeight + LIFT_SELECTED + 0.25);
  }

  const sorted = [...state.dongs].sort((a, b) => b.areaKm2 - a.areaKm2);
  sorted.forEach((d, i) => {
    d.rank = i + 1;
  });

  state.totalArea = total;
  state.maxAreaDong = sorted[0] || null;
  state.maxTop = maxTop;
  for (const gu of GU_META) gu.bounds = guBoxes.get(gu.code);
  state.cityBox = {
    minX: state.rawBox.minX - cx,
    maxX: state.rawBox.maxX - cx,
    minZ: state.rawBox.minZ - cz,
    maxZ: state.rawBox.maxZ - cz,
  };
}

/* ==========================================================================
   Geometry
   ========================================================================== */

function ringToVectors(ring) {
  const pts = [];
  const n = ring.length;
  const closed = ring[0][0] === ring[n - 1][0] && ring[0][1] === ring[n - 1][1];
  const end = closed ? n - 1 : n;
  for (let i = 0; i < end; i++) {
    const [x, z] = world(ring[i]);
    const p = new THREE.Vector2(x, -z); // Shape XY → after rotateX(-90°): X=east, Y=height, Z=south
    const prev = pts[pts.length - 1];
    if (!prev || prev.distanceToSquared(p) > 1e-10) pts.push(p);
  }
  return pts;
}

function buildShapes(geometry) {
  const polys = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  const shapes = [];
  for (const rings of polys) {
    if (!rings || !rings.length || rings[0].length < 4) continue;
    const shape = new THREE.Shape(ringToVectors(rings[0]));
    for (let i = 1; i < rings.length; i++) {
      if (rings[i].length >= 4) shape.holes.push(new THREE.Path(ringToVectors(rings[i])));
    }
    shapes.push(shape);
  }
  return shapes;
}

function buildWorld() {
  // --- Plinth: the dissolved city outline, extruded downward ---------------
  const cityFeature = state.boundsGeo.find((f) => f.properties && f.properties.kind === 'city');
  if (cityFeature) {
    const shapes = buildShapes(cityFeature.geometry);
    const geo = new THREE.ExtrudeGeometry(shapes, {
      depth: 0.55,
      bevelEnabled: false,
      curveSegments: 1,
      steps: 1,
    });
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshStandardMaterial({
      color: 0x0c1528,
      roughness: 0.52,
      metalness: 0.45,
      envMapIntensity: 0.6,
    });
    const plinth = new THREE.Mesh(geo, mat);
    plinth.position.y = -0.55;
    plinth.castShadow = true;
    plinth.receiveShadow = true;
    scene.add(plinth);

    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(geo, 24),
      new THREE.LineBasicMaterial({ color: 0x52698f, transparent: true, opacity: 0.42, toneMapped: false })
    );
    plinth.add(edges);
  }

  // --- Ground plane that only catches shadows ------------------------------
  const shadowPlane = new THREE.Mesh(
    new THREE.PlaneGeometry(400, 400),
    new THREE.ShadowMaterial({ opacity: 0.38, transparent: true })
  );
  shadowPlane.rotation.x = -Math.PI / 2;
  shadowPlane.position.y = -0.57;
  shadowPlane.receiveShadow = true;
  scene.add(shadowPlane);

  // --- One extruded column per administrative dong -------------------------
  const edgeMat = new THREE.LineBasicMaterial({
    color: 0x071021,
    transparent: true,
    opacity: 0.48,
    toneMapped: false,
  });

  state.dongs.forEach((d, index) => {
    const shapes = buildShapes(d.geometry);
    const geo = new THREE.ExtrudeGeometry(shapes, {
      depth: d.baseHeight,
      bevelEnabled: false,
      curveSegments: 1,
      steps: 1,
    });
    geo.rotateX(-Math.PI / 2);

    const capMat = new THREE.MeshStandardMaterial({
      color: d.guColor.clone(),
      roughness: 0.4,
      metalness: 0.14,
      emissive: d.guColor.clone(),
      emissiveIntensity: 0.05,
      envMapIntensity: 0.8,
    });
    const sideMat = new THREE.MeshStandardMaterial({
      color: d.guColor.clone().multiplyScalar(0.46),
      roughness: 0.52,
      metalness: 0.22,
      emissive: d.guColor.clone(),
      emissiveIntensity: 0.02,
      envMapIntensity: 0.42,
    });

    const mesh = new THREE.Mesh(geo, [capMat, sideMat]);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.dong = d;

    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 28), edgeMat);
    edges.raycast = () => {}; // never let edge lines steal a pick
    mesh.add(edges);
    scene.add(mesh);

    d.mesh = mesh;
    d.capMat = capMat;
    d.sideMat = sideMat;
    d.capBase = d.guColor.clone();
    d.scaleTarget = 1;
    d.lift = 0;
    d.hoverT = 0;
    d.selectedT = 0;
    d.growDelay = REDUCED ? 0 : index * 0.014;
    if (!REDUCED) mesh.scale.y = 0.001; // grows in on load

    const labelEl = document.createElement('div');
    labelEl.className = 'map-label';
    labelEl.textContent = d.name;
    dom.labels.appendChild(labelEl);
    d.labelEl = labelEl;

    dongMeshes.push(mesh);
  });

  // Measure every label once (single layout pass).
  for (const d of state.dongs) {
    d.labelW = d.labelEl.offsetWidth || 44;
    d.labelH = d.labelEl.offsetHeight || 18;
  }
}

/* ==========================================================================
   Sidebar UI
   ========================================================================== */

const ARROW_SVG =
  '<svg class="legend-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';

function setupUI() {
  dom.statDong.textContent = String(state.dongs.length);
  dom.statArea.textContent = state.totalArea.toFixed(1);

  for (const gu of GU_META) {
    const group = state.dongs.filter((d) => d.guCode === gu.code); // already area-desc
    const guArea = group.reduce((sum, d) => sum + d.areaKm2, 0);

    // Legend row
    const legendBtn = document.createElement('button');
    legendBtn.type = 'button';
    legendBtn.className = 'legend-item';
    legendBtn.style.setProperty('--c', gu.color);
    legendBtn.title = `${gu.name} 영역으로 이동`;
    legendBtn.innerHTML =
      '<span class="legend-swatch" aria-hidden="true"></span>' +
      '<span class="legend-text"><strong></strong><small></small></span>' +
      ARROW_SVG;
    legendBtn.querySelector('strong').textContent = gu.name;
    legendBtn.querySelector('small').textContent = `${group.length}개 동 · ${guArea.toFixed(1)} km²`;
    legendBtn.addEventListener('click', () => {
      closeDrawer();
      selectDong(null);
      flyToDongs(
        state.dongs.filter((d) => d.guCode === gu.code),
        { padding: 1.34, duration: 840 }
      );
    });
    dom.legend.appendChild(legendBtn);

    // List group
    const listGroup = document.createElement('div');
    listGroup.className = 'list-group';

    const head = document.createElement('div');
    head.className = 'list-group-head';
    head.style.setProperty('--c', gu.color);
    const dot = document.createElement('span');
    dot.className = 'dot';
    dot.setAttribute('aria-hidden', 'true');
    const groupName = document.createElement('span');
    groupName.textContent = gu.name;
    const groupMeta = document.createElement('span');
    groupMeta.className = 'group-meta';
    groupMeta.textContent = `${group.length}개 동`;
    head.append(dot, groupName, groupMeta);
    listGroup.appendChild(head);

    for (const d of group) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dong-item';
      btn.style.setProperty('--c', d.guColorHex);
      btn.dataset.code = d.code;
      btn.setAttribute('aria-pressed', 'false');
      btn.title = `${d.name} · ${d.areaKm2.toFixed(2)} km²`;

      const swatch = document.createElement('span');
      swatch.className = 'dong-swatch';
      swatch.setAttribute('aria-hidden', 'true');
      const nameEl = document.createElement('span');
      nameEl.className = 'dong-name';
      nameEl.textContent = d.name;
      const areaEl = document.createElement('span');
      areaEl.className = 'dong-area';
      areaEl.textContent = `${d.areaKm2.toFixed(2)} km²`;
      btn.append(swatch, nameEl, areaEl);

      btn.addEventListener('click', () => {
        const wasOpen = dom.app.classList.contains('drawer-open');
        closeDrawer();
        selectDong(d.code, { fly: true });
        if (wasOpen) {
          requestAnimationFrame(() => dom.detailClose.focus({ preventScroll: true }));
        }
      });
      btn.addEventListener('pointerenter', (e) => {
        if (e.pointerType !== 'touch') setHovered(d, 'list');
      });
      btn.addEventListener('pointerleave', () => {
        if (state.hovered === d) setHovered(null, 'list');
      });
      btn.addEventListener('focus', () => setHovered(d, 'list'));
      btn.addEventListener('blur', () => {
        if (state.hovered === d) setHovered(null, 'list');
      });

      d.listEl = btn;
      listGroup.appendChild(btn);
    }

    dom.dongList.appendChild(listGroup);
  }
}

/* ==========================================================================
   Hover / selection
   ========================================================================== */

function setHovered(dong, source) {
  if (state.hovered === dong) {
    if (dong && source === 'map') {
      dom.tooltip.classList.add('is-visible');
      positionTooltip(state.pointer.clientX, state.pointer.clientY);
    }
    return;
  }

  const prev = state.hovered;
  state.hovered = dong || null;

  if (prev) {
    if (prev.listEl) prev.listEl.classList.remove('is-hovered');
    prev.labelEl.classList.remove('is-hovered');
  }
  if (state.hovered) {
    if (state.hovered.listEl) state.hovered.listEl.classList.add('is-hovered');
    state.hovered.labelEl.classList.add('is-hovered');
  }

  const onMap = !!state.hovered && source === 'map';
  renderer.domElement.classList.toggle('is-hovering', onMap);
  if (onMap) showTooltip(state.hovered);
  else hideTooltip();
}

function showTooltip(d) {
  dom.ttGu.textContent = d.gu;
  dom.tooltip.style.setProperty('--c', d.guColorHex);
  dom.ttName.textContent = d.name;
  dom.ttArea.textContent = `면적 ${d.areaKm2.toFixed(2)} km²`;
  dom.tooltip.classList.add('is-visible');
  positionTooltip(state.pointer.clientX, state.pointer.clientY);
}

function hideTooltip() {
  dom.tooltip.classList.remove('is-visible');
}

function positionTooltip(x, y) {
  const tt = dom.tooltip;
  const w = tt.offsetWidth || 150;
  const h = tt.offsetHeight || 70;
  let left = x + 16;
  let top = y + 16;
  if (left + w > window.innerWidth - 8) left = x - w - 14;
  if (top + h > window.innerHeight - 8) top = y - h - 14;
  left = Math.max(8, left);
  top = Math.max(8, top);
  tt.style.transform = `translate3d(${left}px, ${top}px, 0)`;
}

function pickDong(clientX, clientY) {
  const rect = renderer.domElement.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return null;
  pointerNdc.set(
    ((clientX - rect.left) / rect.width) * 2 - 1,
    -((clientY - rect.top) / rect.height) * 2 + 1
  );
  raycaster.setFromCamera(pointerNdc, camera);
  const hits = raycaster.intersectObjects(dongMeshes, false);
  return hits.length ? hits[0].object.userData.dong : null;
}

function selectDong(code, { fly = false } = {}) {
  const next = code ? state.byCode.get(code) || null : null;
  state.selected = next;
  applySelectionUI();

  if (next && fly) {
    flyToDongs([next], { padding: 1.85, duration: 780 });
  }
}

function applySelectionUI() {
  const sel = state.selected;
  dom.stage.classList.toggle('has-selection', !!sel);

  for (const d of state.dongs) {
    const on = d === sel;
    if (d.listEl) {
      d.listEl.classList.toggle('is-selected', on);
      d.listEl.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    d.labelEl.classList.toggle('is-selected', on);
  }

  if (sel) {
    const largest = state.maxAreaDong;
    dom.detailCard.style.setProperty('--gu-color', sel.guColorHex);
    dom.detailGu.textContent = sel.gu;
    dom.detailName.textContent = sel.name;
    dom.detailArea.textContent = `${sel.areaKm2.toFixed(2)} km²`;
    dom.detailRank.textContent = `${sel.rank} / ${state.dongs.length}`;
    dom.detailShare.textContent = `${((sel.areaKm2 / state.totalArea) * 100).toFixed(1)}%`;
    dom.detailMeter.style.width = `${Math.max(3, (sel.areaKm2 / largest.areaKm2) * 100).toFixed(1)}%`;
    dom.detailCaption.textContent = `막대는 가장 넓은 행정동(${largest.name}, ${largest.areaKm2.toFixed(2)} km²) 대비 면적입니다.`;
    dom.detailCard.classList.add('is-open');
    dom.detailCard.inert = false;
    dom.detailCard.setAttribute('aria-hidden', 'false');
    if (sel.listEl) {
      sel.listEl.scrollIntoView({ block: 'nearest', behavior: REDUCED ? 'auto' : 'smooth' });
    }
  } else {
    dom.detailCard.classList.remove('is-open');
    dom.detailCard.inert = true;
    dom.detailCard.setAttribute('aria-hidden', 'true');
  }
}

/* ==========================================================================
   Camera: framing, flight, toolbar actions
   ========================================================================== */

function homeAngles() {
  return camera.aspect < 0.82 ? HOME_PORTRAIT : HOME_LANDSCAPE;
}

function entriesForDongs(dongs) {
  return dongs.map((d) => ({
    vertices: d.vertices,
    topY: d.baseHeight * d.scaleTarget + (d === state.selected ? LIFT_SELECTED : 0) + 0.12,
  }));
}

/**
 * Exact "fit these columns into the frustum" computation for a chosen view
 * direction. Every polygon vertex is tested at ground level and at the top of
 * its column, so the real city shape (not a loose bounding box) fills the view.
 */
function fitRegion(entries, { az, polar, padding }) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const e of entries) {
    for (const v of e.vertices) {
      if (v.x < minX) minX = v.x;
      if (v.x > maxX) maxX = v.x;
      if (v.z < minZ) minZ = v.z;
      if (v.z > maxZ) maxZ = v.z;
    }
  }
  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;
  const target = new THREE.Vector3(cx, 0.35, cz);

  const dir = new THREE.Vector3(
    Math.sin(az) * Math.sin(polar),
    Math.cos(polar),
    Math.cos(az) * Math.sin(polar)
  ).normalize(); // target → camera
  const forward = dir.clone().negate();
  const right = new THREE.Vector3().crossVectors(forward, new THREE.Vector3(0, 1, 0)).normalize();
  const up = new THREE.Vector3().crossVectors(right, forward).normalize();

  const tanV = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
  const tanH = tanV * camera.aspect;
  const q = new THREE.Vector3();
  let dist = 0;

  for (const e of entries) {
    for (const v of e.vertices) {
      for (let i = 0; i < 2; i++) {
        q.set(v.x - cx, (i === 0 ? 0 : e.topY) - target.y, v.z - cz);
        const along = q.dot(forward);
        dist = Math.max(
          dist,
          Math.abs(q.dot(right)) / tanH - along,
          Math.abs(q.dot(up)) / tanV - along
        );
      }
    }
  }

  dist = Math.max(dist, 4) * padding;
  return { target, position: target.clone().addScaledVector(dir, dist), distance: dist };
}

function homeView() {
  const ang = homeAngles();
  return fitRegion(entriesForDongs(state.dongs), { ...ang, padding: 1.06 });
}

function flyToDongs(dongs, { padding = 1.2, duration = 780 } = {}) {
  const ang = homeAngles();
  const view = fitRegion(entriesForDongs(dongs), { ...ang, padding });
  startFlight(view.target, view.position, duration);
}

function startFlight(target, position, duration = 760, { home = false } = {}) {
  state.userInteracted = !home;

  if (REDUCED || duration <= 0) {
    state.flight = null;
    controls.enabled = true;
    camera.position.copy(position);
    controls.target.copy(target);
    controls.update();
    return;
  }

  const resumeAutoRotate = controls.autoRotate;
  controls.autoRotate = false;
  controls.enabled = false;
  state.flight = {
    fromPos: camera.position.clone(),
    toPos: position.clone(),
    fromTarget: controls.target.clone(),
    toTarget: target.clone(),
    start: performance.now(),
    duration,
    resumeAutoRotate,
  };
}

function updateFlight(now) {
  const f = state.flight;
  if (!f) return;
  const k = Math.min(1, Math.max(0, (now - f.start) / f.duration));
  const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
  camera.position.lerpVectors(f.fromPos, f.toPos, e);
  controls.target.lerpVectors(f.fromTarget, f.toTarget, e);

  if (k >= 1) {
    state.flight = null;
    controls.enabled = true;
    controls.autoRotate = f.resumeAutoRotate && !REDUCED;
    updateRotateButton();
    controls.update();
  }
}

function goHome() {
  selectDong(null);
  if (controls.autoRotate) {
    controls.autoRotate = false;
    updateRotateButton();
  }
  const view = homeView();
  startFlight(view.target, view.position, 820, { home: true });
}

function toggleRotate() {
  controls.autoRotate = !controls.autoRotate;
  updateRotateButton();
}

function updateRotateButton() {
  const on = !!controls.autoRotate;
  dom.rotateBtn.classList.toggle('is-active', on);
  dom.rotateBtn.setAttribute('aria-pressed', String(on));
}

function setHeightMode(mode) {
  if (!HEIGHT_FN[mode] || state.heightMode === mode) return;
  state.heightMode = mode;
  for (const d of state.dongs) {
    d.scaleTarget = HEIGHT_FN[mode](d.areaKm2) / d.baseHeight;
    if (REDUCED) d.mesh.scale.y = d.scaleTarget;
  }
  for (const btn of dom.segBtns) {
    const on = btn.dataset.height === mode;
    btn.classList.toggle('is-active', on);
    btn.setAttribute('aria-pressed', String(on));
  }
}

/* ==========================================================================
   Mobile drawer
   ========================================================================== */

function syncSidebarInert() {
  const open = dom.app.classList.contains('drawer-open');
  dom.sidebar.inert = !desktopQuery.matches && !open;
}

function openDrawer() {
  dom.app.classList.add('drawer-open');
  dom.menuBtn.setAttribute('aria-expanded', 'true');
  syncSidebarInert();
  dom.drawerClose.focus({ preventScroll: true });
}

function closeDrawer({ restoreFocus = false } = {}) {
  if (!dom.app.classList.contains('drawer-open')) return;
  dom.app.classList.remove('drawer-open');
  dom.menuBtn.setAttribute('aria-expanded', 'false');
  syncSidebarInert();
  if (restoreFocus) dom.menuBtn.focus({ preventScroll: true });
}

/* ==========================================================================
   Events
   ========================================================================== */

function bindEvents() {
  const canvas = renderer.domElement;
  const activePointers = new Set();
  let multiTouch = false;
  let down = null;

  canvas.addEventListener('pointerdown', (e) => {
    activePointers.add(e.pointerId);
    if (activePointers.size > 1) multiTouch = true;
    down = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now() };
  });

  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    state.pointer.clientX = e.clientX;
    state.pointer.clientY = e.clientY;
    state.pointer.inside = true;
    state.pointer.dirty = true;
    if (dom.tooltip.classList.contains('is-visible')) positionTooltip(e.clientX, e.clientY);
  });

  canvas.addEventListener('pointerleave', () => {
    state.pointer.inside = false;
    state.pointer.dirty = true;
  });

  const releasePointer = (e) => {
    activePointers.delete(e.pointerId);
    if (!down || down.id !== e.pointerId) return;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    const elapsed = performance.now() - down.t;
    const wasMulti = multiTouch;
    down = null;
    if (activePointers.size === 0) multiTouch = false;
    if (e.type === 'pointerup' && !wasMulti && moved <= 6 && elapsed <= 700) {
      handleTap(e.clientX, e.clientY);
    }
  };
  canvas.addEventListener('pointerup', releasePointer);
  canvas.addEventListener('pointercancel', releasePointer);

  controls.addEventListener('start', () => {
    state.userInteracted = true;
  });

  dom.detailClose.addEventListener('click', () => selectDong(null));
  if (dom.detailCityBtn) {
    dom.detailCityBtn.addEventListener('click', () =>
      setMode('city', { spawnCode: state.selected ? state.selected.code : null })
    );
  }

  dom.resetBtn.addEventListener('click', goHome);
  dom.rotateBtn.addEventListener('click', toggleRotate);
  if (dom.enterCityBtn) dom.enterCityBtn.addEventListener('click', () => setMode('city'));
  for (const btn of dom.segBtns) {
    btn.addEventListener('click', () => setHeightMode(btn.dataset.height));
  }

  dom.menuBtn.addEventListener('click', openDrawer);
  dom.drawerClose.addEventListener('click', () => closeDrawer({ restoreFocus: true }));
  dom.drawerBackdrop.addEventListener('click', () => closeDrawer({ restoreFocus: true }));

  desktopQuery.addEventListener('change', () => {
    if (desktopQuery.matches) closeDrawer();
    syncSidebarInert();
  });

  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (dom.app.classList.contains('drawer-open')) {
      closeDrawer({ restoreFocus: true });
    } else if (state.selected) {
      selectDong(null);
    }
  });

  dom.detailCard.inert = true;
  syncSidebarInert();

  dom.dongList.addEventListener('scroll', updateListFade, { passive: true });
  updateListFade();
}

function updateListFade() {
  const el = dom.dongList;
  el.classList.toggle('is-at-end', el.scrollTop + el.clientHeight >= el.scrollHeight - 4);
}

function handleTap(clientX, clientY) {
  const d = pickDong(clientX, clientY);
  if (d) {
    selectDong(state.selected === d ? null : d.code, { fly: false });
  } else if (state.selected) {
    selectDong(null);
  }
}

function processPointer() {
  if (!state.pointer.dirty) return;
  state.pointer.dirty = false;
  const d = state.pointer.inside ? pickDong(state.pointer.clientX, state.pointer.clientY) : null;
  setHovered(d, 'map');
}

/* ==========================================================================
   Resize & render loop
   ========================================================================== */

function resize() {
  if (!renderer || !camera) return;
  const rect = dom.stage.getBoundingClientRect();
  const w = Math.max(1, Math.round(rect.width));
  const h = Math.max(1, Math.round(rect.height));
  state.viewW = w;
  state.viewH = h;

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();

  if (state.ready && !state.userInteracted && !state.flight) {
    const view = homeView();
    camera.position.copy(view.position);
    controls.target.copy(view.target);
    controls.maxDistance = Math.max(90, view.distance * 1.35);
    controls.update();
  }

  if (state.ready) updateListFade();
  state.pointer.dirty = true;
}

function updateDongs(dt) {
  const k = 1 - Math.exp(-dt * 13);
  for (const d of state.dongs) {
    if (d.growDelay > 0) d.growDelay -= dt;

    const isHover = state.hovered === d;
    const isSel = state.selected === d;
    d.hoverT += ((isHover ? 1 : 0) - d.hoverT) * k;
    d.selectedT += ((isSel ? 1 : 0) - d.selectedT) * k;

    const liftTarget = isSel ? LIFT_SELECTED : isHover ? LIFT_HOVER : 0;
    d.lift += (liftTarget - d.lift) * (REDUCED ? 1 : k);
    d.mesh.position.y = d.lift;

    if (d.growDelay <= 0) {
      const sy = d.mesh.scale.y;
      d.mesh.scale.y = REDUCED ? d.scaleTarget : sy + (d.scaleTarget - sy) * k;
    }

    const h = d.hoverT;
    const s = d.selectedT;
    d.capMat.emissiveIntensity = 0.05 + 0.1 * h + 0.14 * s;
    d.sideMat.emissiveIntensity = 0.02 + 0.08 * h + 0.14 * s;
    d.capMat.color.copy(d.capBase).lerp(WHITE, 0.05 * h + 0.05 * s);
  }
}

function updateLabels() {
  if (!state.dongs.length) return;
  const W = state.viewW;
  const H = state.viewH;
  const candidates = [];

  for (const d of state.dongs) {
    const topY = d.lift + d.baseHeight * d.mesh.scale.y + 0.1;
    _v.set(d.worldX, topY, d.worldZ).project(camera);
    if (_v.z < -1 || _v.z > 1) continue;
    const x = (_v.x * 0.5 + 0.5) * W;
    const y = (-_v.y * 0.5 + 0.5) * H;
    if (x < -80 || x > W + 80 || y < -40 || y > H + 40) continue;
    let pri = 1;
    if (d === state.selected) pri = 3;
    else if (d === state.hovered) pri = 2;
    candidates.push({ d, x, y: y - 6, pri });
  }

  // Selected > hovered > larger area first; then greedy non-overlapping placement.
  candidates.sort((a, b) => b.pri - a.pri || b.d.areaKm2 - a.d.areaKm2);
  _placed.length = 0;

  for (const c of candidates) {
    const w = c.d.labelW;
    const h = c.d.labelH;
    const left = c.x - w / 2;
    const right = c.x + w / 2;
    const top = c.y - h;
    const bottom = c.y;

    let ok = left >= 2 && right <= W - 2 && top >= 2 && bottom <= H - 2;
    if (ok) {
      for (let i = 0; i < _placed.length; i++) {
        const r = _placed[i];
        if (left < r.right + 4 && right > r.left - 4 && top < r.bottom + 3 && bottom > r.top - 3) {
          ok = false;
          break;
        }
      }
    }

    const el = c.d.labelEl;
    if (ok) {
      _placed.push({ left, top, right, bottom });
      el.style.transform = `translate3d(${c.x.toFixed(1)}px, ${c.y.toFixed(1)}px, 0) translate(-50%, -100%)`;
      el.classList.add('is-visible');
    } else {
      el.classList.remove('is-visible');
    }
  }
}

let lastTime = 0;

function tick(now) {
  requestAnimationFrame(tick);
  if (state.mode === 'city') {
    lastTime = now;
    return;
  }
  const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000 || 0.016));
  lastTime = now;

  processPointer();

  if (state.flight) updateFlight(now);
  else controls.update(dt);

  updateDongs(dt);
  renderer.render(scene, camera);
  updateLabels();
}

/* ==========================================================================
   Mode switch: 3D atlas ⇄ walkable city
   ========================================================================== */

const city = createCity({ onExit: () => setMode('map') });

function setMode(mode, opts = {}) {
  if (state.mode === mode) return;
  state.mode = mode;
  if (mode === 'city') {
    closeDrawer();
    // Keep any selected dong card alive so returning to the map restores it.
    setHovered(null, 'ui');
    hideTooltip();
    dom.app.dataset.mode = 'city';
    dom.sidebar.inert = true;
    dom.stage.setAttribute('aria-hidden', 'true');
    // spawnCode is only sent when entering from a dong's detail card: the city
    // then starts inside that dong (e.g. 대화동). The toolbar button resumes.
    city.enter({ spawnCode: opts.spawnCode || null });
  } else {
    city.exit();
    dom.app.dataset.mode = 'map';
    dom.stage.removeAttribute('aria-hidden');
    syncSidebarInert();
    resize();
    controls.update();
    state.pointer.dirty = true;
  }
}

if (dom.app && !dom.app.dataset.mode) dom.app.dataset.mode = 'map';

init();
