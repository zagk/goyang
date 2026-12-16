/* ==========================================================================
   도시 탐험 모드 — GTA-like third-person walkable city
   (라페스타 · 웨스턴돔 · 정발산 · 대화동 일대)
   Data: OpenStreetMap contributors (ODbL 1.0) + Kakao Local API place names
   and addresses, pre-processed by scripts/build_city.py into data/city.json.
   ========================================================================== */

import * as THREE from 'three';

const DATA_URL = './data/city.json';

export const CITY_CATS = {
  food: { label: '음식점', color: '#ff8a3d' },
  cafe: { label: '카페·베이커리', color: '#ffd447' },
  mart: { label: '마트·쇼핑', color: '#4fd690' },
  fashion: { label: '패션·뷰티', color: '#ff6fb5' },
  life: { label: '생활·서비스', color: '#52b6ff' },
  health: { label: '의료·건강', color: '#9d8cff' },
  culture: { label: '문화·여가', color: '#ff5d6c' },
  finance: { label: '금융', color: '#b9c4d6' },
  stay: { label: '숙박', color: '#d6a77a' },
  parking: { label: '주차장', color: '#8e9ab0' },
  public: { label: '공공기관', color: '#2fd0b4' },
};
const CAT_ORDER = ['food', 'cafe', 'mart', 'fashion', 'life', 'health', 'culture', 'finance', 'stay', 'parking', 'public'];
const CAT_FALLBACK = { label: '기타', color: '#b0bac9' };
const LABEL_FONT = '"Pretendard Variable", Pretendard, "Noto Sans KR", "Apple SD Gothic Neo", "Malgun Gothic", "Segoe UI", sans-serif';

/* ------------------------------ tuning ---------------------------------- */

const TILE_U = 13.6; // 4 window bays
const TILE_V = 12.8; // 4 floors
const LAYER = {
  ground: -0.06,
  park: 0.0,
  water: 0.015,
  sports: 0.03,
  plaza: 0.04,
  path: 0.06,
  road: 0.075,
  lane: 0.095,
  feet: 0.078,
};
const WALK_SPEED = 3.7;
const RUN_SPEED = 6.9;
const JUMP_SPEED = 5.7;
const GRAVITY = 15.5;
const PLAYER_RADIUS = 0.42;
const CAM_MIN_DIST = 5.0;
const CAM_MAX_DIST = 27.0;
const CAM_MIN_PITCH = 0.1;
const CAM_MAX_PITCH = 1.18;
const SUN_OFFSET = new THREE.Vector3(50, 108, 42);
const PROPS_MAX_TREES = 620;
const PROPS_MAX_LAMPS = 130;
const PROPS_MAX_CARS = 28;
const SIGN_POOL = 56; // number of simultaneously rendered 3D signboards near the player
const SIGN_RANGE = 60; // metres
const LABEL_POOL = 38; // DOM label chips (recycled for nearby POIs / landmarks / target)
const LABEL_POI_RANGE = 76;
const POI_GRID_CELL = 32;
const CAM_PAN_LIMIT = 170;
const SHOP_LIST_PAGE = 120;
const NPC_COUNT = 22;
const CYCLIST_COUNT = 14;
const MM_MIN = 120; // minimap width in CSS px
const MM_MAX = 440;
const MM_STORE_KEY = 'goyang:minimap-size';

const PALETTES = [
  { wall: '#d6c09f', trim: '#bca583', glass: '#20304a' },
  { wall: '#c27f5f', trim: '#a4674b', glass: '#1d2a3f' },
  { wall: '#98a7bb', trim: '#7e8da3', glass: '#1a2740' },
  { wall: '#e7dcc8', trim: '#cdbfa6', glass: '#243653' },
  { wall: '#8e6a55', trim: '#755645', glass: '#1b2536' },
  { wall: '#7e8fa6', trim: '#67788f', glass: '#172339' },
  { wall: '#cabfae', trim: '#b0a390', glass: '#1f2f49' },
  { wall: '#ab9fb6', trim: '#91849e', glass: '#1c2942' },
];
const ROOFS = ['#6d6b72', '#7c7167', '#5c6573'];
const CAR_COLORS = ['#d94f45', '#e9e9ea', '#3f6fd8', '#f2c14e', '#2f3542', '#aab3c0', '#2fa7a0', '#e07b39'];

/* ------------------------------ utilities -------------------------------- */

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const tau = Math.PI * 2;

function mulberry32(seed) {
  let a = seed >>> 0;
  return function rng() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function dampAngle(current, target, rate, dt) {
  let diff = (target - current) % tau;
  if (diff > Math.PI) diff -= tau;
  if (diff < -Math.PI) diff += tau;
  return current + diff * (1 - Math.exp(-rate * dt));
}

function pointInPoly(x, z, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const zi = poly[i][1];
    const xj = poly[j][0];
    const zj = poly[j][1];
    if (zi > z !== zj > z) {
      const cross = ((xj - xi) * (z - zi)) / (zj - zi) + xi;
      if (x < cross) inside = !inside;
    }
  }
  return inside;
}

function pickPalette(kind, id) {
  const r = hashStr(id) % 100;
  if (kind === 'residential' || kind === 'house' || kind === 'detached' || kind === 'terrace') {
    return [0, 3, 6, 1, 7][r % 5];
  }
  if (kind === 'apartments') return [3, 2, 6, 0, 7][r % 5];
  if (['commercial', 'retail', 'mall', 'department_store', 'hotel', 'office'].includes(kind)) {
    return [1, 2, 5, 0, 7, 3, 4][r % 7];
  }
  if (['yes', 'public', 'civic', 'government', 'school', 'hospital', 'college', 'university'].includes(kind)) {
    return [3, 2, 6, 2, 0][r % 5];
  }
  return [0, 6, 4, 1, 7][r % 5];
}

function pickRoof(kind, id) {
  const r = hashStr(id + 'r') % 3;
  if (['commercial', 'retail', 'mall', 'department_store', 'hotel'].includes(kind)) return r === 0 ? 1 : 2;
  if (kind === 'apartments') return r === 2 ? 1 : 0;
  return r;
}

/* ==========================================================================
   Factory
   ========================================================================== */

export function createCity({ onExit } = {}) {
  const $ = (id) => document.getElementById(id);
  const dom = {
    root: $('cityRoot'),
    host: $('cityCanvasHost'),
    labels: $('cityLabels'),
    loading: $('cityLoading'),
    loadingText: $('cityLoadingText'),
    exitBtn: $('exitCityBtn'),
    title: $('cityTitle'),
    subtitle: $('citySubtitle'),
    openShopsBtn: $('openShopsBtn'),
    shopBadge: $('shopCountBadge'),
    waypointBar: $('waypointBar'),
    wpDot: $('wpDot'),
    wpName: $('wpName'),
    wpDist: $('wpDist'),
    wpCancel: $('waypointCancel'),
    nearbyList: $('nearbyList'),
    minimap: $('minimap'),
    minimapResize: $('minimapResize'),
    wpGoBtn: $('wpGoBtn'),
    topBar: document.querySelector('.city-top'),
    minimapPanel: document.querySelector('.city-minimap'),
    nearbyPanel: document.querySelector('.city-nearby'),
    hintBar: document.querySelector('.city-hint'),
    touchPad: document.querySelector('.touch-pad'),
    touchActions: document.querySelector('.touch-actions'),
    hint: document.querySelector('.city-hint'),
    shopsPanel: $('shopsPanel'),
    shopsCloseBtn: $('shopsCloseBtn'),
    shopsTotal: $('shopsTotal'),
    shopFilters: $('shopFilters'),
    shopsStatus: $('shopsStatus'),
    shopsList: $('shopsList'),
    shopsSearchResults: $('shopsSearchResults'),
    shopsEmpty: $('shopsEmpty'),
    searchWrap: $('citySearch'),
    searchInput: $('citySearchInput'),
    searchClear: $('citySearchClear'),
    searchResults: $('citySearchResults'),
    shopSearchInput: $('shopSearchInput'),
    shopSearchClear: $('shopSearchClear'),
    shopsMoreBtn: $('shopsMoreBtn'),
    toast: $('cityToast'),
  };

  let data = null;
  let inited = false;
  let initPromise = null;
  let active = false;
  let renderer = null;
  let scene = null;
  let camera = null;
  let sun = null;
  let canvas = null;
  let minimapStatic = null;
  let minimapLayout = null;
  let beacon = null;
  let beaconMats = null;
  let toastTimer = 0;
  let mmCtx = null;
  let lastTime = 0;

  const keys = new Set();
  let jumpQueued = false;
  let dragState = null;

  const state = {
    player: { x: 0, z: 0, y: 0, yaw: 0, vx: 0, vz: 0, vy: 0, grounded: true, speed: 0, phase: 0, moveBlend: 0, runBlend: 0 },
    camYaw: 0,
    camPitch: 0.36,
    camDist: 12.0,
    camTarget: new THREE.Vector3(),
    parts: null,
    targetPoi: null,
    customTarget: null,
    camPan: { x: 0, z: 0 },
    searchQuery: '',
    searchOpen: false,
    searchHits: [],
    searchActive: -1,
    searchDocs: null,
    poiGrid: new Map(),
    signSlots: [],
    signCellKey: '',
    labelSlots: [],
    labelWidths: new Map(),
    labelCtx: null,
    viewW: 1,
    viewH: 1,
    bounds: { minX: -1, maxX: 1, minZ: -1, maxZ: 1 },
    grid: new Map(),
    shopFilter: 'all',
    shopListLimit: SHOP_LIST_PAGE,
    renderedRows: [],
    nearSig: '',
    panelOpen: false,
    uiTimer: 0,
    shopTimer: 0,
    started: false,
    npcs: null,
    cyclists: null,
    minimapSize: null,
    mmPing: null,
  };

  /* ------------------------------ collision ------------------------------ */

  const CELL = 24;
  const GRID_OFFSET = 512;
  const GRID_STRIDE = 2048;

  function cellKey(gx, gz) {
    return (gx + GRID_OFFSET) * GRID_STRIDE + (gz + GRID_OFFSET);
  }

  function buildGrid(buildings) {
    state.grid.clear();
    for (const b of buildings) {
      const xs = b.outline.map((p) => p[0]);
      const zs = b.outline.map((p) => p[1]);
      b.minX = Math.min(...xs);
      b.maxX = Math.max(...xs);
      b.minZ = Math.min(...zs);
      b.maxZ = Math.max(...zs);
      const gx0 = Math.floor((b.minX - 1.5) / CELL);
      const gx1 = Math.floor((b.maxX + 1.5) / CELL);
      const gz0 = Math.floor((b.minZ - 1.5) / CELL);
      const gz1 = Math.floor((b.maxZ + 1.5) / CELL);
      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gz = gz0; gz <= gz1; gz++) {
          const key = cellKey(gx, gz);
          let list = state.grid.get(key);
          if (!list) {
            list = [];
            state.grid.set(key, list);
          }
          list.push(b);
        }
      }
    }
  }

  function collidesAt(x, z, r) {
    const gx = Math.floor(x / CELL);
    const gz = Math.floor(z / CELL);
    for (let ix = gx - 1; ix <= gx + 1; ix++) {
      for (let iz = gz - 1; iz <= gz + 1; iz++) {
        const list = state.grid.get(cellKey(ix, iz));
        if (!list) continue;
        for (let k = 0; k < list.length; k++) {
          const b = list[k];
          if (x < b.minX - r || x > b.maxX + r || z < b.minZ - r || z > b.maxZ + r) continue;
          if (pointInPoly(x, z, b.outline)) return true;
          if (r > 0) {
            if (
              pointInPoly(x + r, z, b.outline) ||
              pointInPoly(x - r, z, b.outline) ||
              pointInPoly(x, z + r, b.outline) ||
              pointInPoly(x, z - r, b.outline)
            ) {
              return true;
            }
          }
        }
      }
    }
    return false;
  }

  /** Returns a building if (x, z) is inside its footprint and it is taller than yMin. */
  function buildingBlocking(x, z, yMin) {
    const gx = Math.floor(x / CELL);
    const gz = Math.floor(z / CELL);
    for (let ix = gx - 1; ix <= gx + 1; ix++) {
      for (let iz = gz - 1; iz <= gz + 1; iz++) {
        const list = state.grid.get(cellKey(ix, iz));
        if (!list) continue;
        for (let k = 0; k < list.length; k++) {
          const b = list[k];
          if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) continue;
          if (b.height > yMin && pointInPoly(x, z, b.outline)) return b;
        }
      }
    }
    return null;
  }

  function inBounds(x, z, margin) {
    return (
      x > state.bounds.minX + margin &&
      x < state.bounds.maxX - margin &&
      z > state.bounds.minZ + margin &&
      z < state.bounds.maxZ - margin
    );
  }

  function tooClose(list, x, z, minDist) {
    const m2 = minDist * minDist;
    for (let i = 0; i < list.length; i++) {
      const dx = list[i].x - x;
      const dz = list[i].z - z;
      if (dx * dx + dz * dz < m2) return true;
    }
    return false;
  }

  /* ------------------------------ textures ------------------------------- */

  function makeFacadeMaterial(pi, anisotropy) {
    const pal = PALETTES[pi];
    const size = 512;
    const cell = 128;
    const mapC = document.createElement('canvas');
    mapC.width = mapC.height = size;
    const g = mapC.getContext('2d');
    const emC = document.createElement('canvas');
    emC.width = emC.height = size;
    const e = emC.getContext('2d');

    g.fillStyle = pal.wall;
    g.fillRect(0, 0, size, size);
    e.fillStyle = '#000';
    e.fillRect(0, 0, size, size);

    // subtle floor bands + panel seams
    g.fillStyle = 'rgba(0,0,0,0.075)';
    for (let r = 0; r < 4; r++) g.fillRect(0, r * cell + cell - 6, size, 6);
    g.fillStyle = 'rgba(255,255,255,0.05)';
    for (let c = 0; c < 4; c++) g.fillRect(c * cell, 0, 2, size);
    g.fillStyle = 'rgba(255,255,255,0.035)';
    for (let r = 0; r < 4; r++) g.fillRect(0, r * cell, size, 2);

    const rng = mulberry32(4401 + pi * 977);
    for (let fy = 0; fy < 4; fy++) {
      for (let bx = 0; bx < 4; bx++) {
        const ox = bx * cell;
        const oy = fy * cell;
        const wx = ox + 22;
        const wy = oy + 28;
        const ww = 84;
        const wh = 72;

        g.fillStyle = pal.trim;
        g.fillRect(wx - 5, wy - 5, ww + 10, wh + 11);
        const gg = g.createLinearGradient(0, wy, 0, wy + wh);
        gg.addColorStop(0, '#56749f');
        gg.addColorStop(0.42, pal.glass);
        gg.addColorStop(1, '#0f1829');
        g.fillStyle = gg;
        g.fillRect(wx, wy, ww, wh);
        g.fillStyle = pal.trim;
        g.fillRect(wx + ww / 2 - 2, wy, 4, wh);
        g.fillRect(wx, wy + wh / 2 - 2, ww, 4);
        g.fillStyle = 'rgba(0,0,0,0.22)';
        g.fillRect(wx - 6, wy + wh + 5, ww + 12, 4);

        if (rng() < 0.37) {
          const warm = ['#ffd791', '#ffc872', '#ffe2a8', '#ffbb62'][Math.floor(rng() * 4)];
          const eg = e.createLinearGradient(0, wy, 0, wy + wh);
          eg.addColorStop(0, warm);
          eg.addColorStop(1, '#ff9e48');
          e.fillStyle = eg;
          e.fillRect(wx, wy, ww, wh);
          e.fillStyle = '#181206';
          e.fillRect(wx + ww / 2 - 2, wy, 4, wh);
          e.fillRect(wx, wy + wh / 2 - 2, ww, 4);
          if (rng() < 0.42) {
            e.fillStyle = 'rgba(0,0,0,0.34)';
            e.fillRect(wx, wy, ww, wh * (0.24 + rng() * 0.32));
          }
        }
      }
    }

    const map = new THREE.CanvasTexture(mapC);
    const em = new THREE.CanvasTexture(emC);
    for (const t of [map, em]) {
      t.colorSpace = THREE.SRGBColorSpace;
      t.wrapS = THREE.RepeatWrapping;
      t.wrapT = THREE.RepeatWrapping;
      t.anisotropy = anisotropy;
    }
    return new THREE.MeshStandardMaterial({
      map,
      emissiveMap: em,
      emissive: 0xffffff,
      emissiveIntensity: 0.95,
      roughness: 0.86,
      metalness: 0.02,
    });
  }

  /* ------------------------------ scene build ----------------------------- */

  function setupRenderer() {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    renderer.setClearColor(0x000000, 0);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.32;
    canvas = renderer.domElement;
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.touchAction = 'none';
    canvas.style.cursor = 'grab';
    canvas.setAttribute('aria-label', '일산 도심 3D 거리 풍경. 키보드로 걸어 다닐 수 있습니다.');
    dom.host.appendChild(canvas);

    scene = new THREE.Scene();
    scene.fog = new THREE.Fog(0x484a7e, 130, 600);

    camera = new THREE.PerspectiveCamera(58, 1, 0.1, 1500);
  }

  function setupLights() {
    const hemi = new THREE.HemisphereLight(0xbdd2ff, 0x6b5648, 1.15);
    scene.add(hemi);

    sun = new THREE.DirectionalLight(0xffd0a0, 3.05);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.left = -72;
    sun.shadow.camera.right = 72;
    sun.shadow.camera.top = 72;
    sun.shadow.camera.bottom = -72;
    sun.shadow.camera.near = 10;
    sun.shadow.camera.far = 300;
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.06;
    scene.add(sun);
    scene.add(sun.target);

    const fill = new THREE.DirectionalLight(0x7c9cff, 0.55);
    fill.position.set(-60, 40, -80);
    scene.add(fill);
  }

  function buildGround() {
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(3600, 3600),
      new THREE.MeshStandardMaterial({ color: 0x3b4152, roughness: 1, metalness: 0 })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = LAYER.ground;
    ground.receiveShadow = true;
    scene.add(ground);
  }

  function geometryFromPositions(positions, withNormalsUp) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    if (withNormalsUp) {
      const n = new Float32Array(positions.length);
      for (let i = 1; i < n.length; i += 3) n[i] = 1;
      geo.setAttribute('normal', new THREE.BufferAttribute(n, 3));
    }
    return geo;
  }

  function pushShapeTriangles(out, outline, y) {
    if (!outline || outline.length < 3) return;
    let geo;
    try {
      const shape = new THREE.Shape(outline.map(([x, z]) => new THREE.Vector2(x, -z)));
      geo = new THREE.ShapeGeometry(shape);
    } catch (err) {
      return;
    }
    geo.rotateX(-Math.PI / 2);
    const p = geo.attributes.position.array;
    for (let i = 0; i < p.length; i += 3) out.push(p[i], y, p[i + 2]);
    geo.dispose();
  }

  function pushRibbon(out, pts, width, y) {
    const hw = width / 2;
    const SEG = 6;
    for (let i = 0; i < pts.length - 1; i++) {
      const x1 = pts[i][0];
      const z1 = pts[i][1];
      const x2 = pts[i + 1][0];
      const z2 = pts[i + 1][1];
      const dx = x2 - x1;
      const dz = z2 - z1;
      const len = Math.hypot(dx, dz);
      if (len < 0.02) continue;
      const nx = (-dz / len) * hw;
      const nz = (dx / len) * hw;
      // wind counter-clockwise seen from above so the face normal is +Y
      const ax = x1 + nx;
      const az = z1 + nz;
      const bx = x1 - nx;
      const bz = z1 - nz;
      const cx = x2 + nx;
      const cz = z2 + nz;
      const dx2 = x2 - nx;
      const dz2 = z2 - nz;
      out.push(ax, y, az, cx, y, cz, bx, y, bz, bx, y, bz, cx, y, cz, dx2, y, dz2);
    }
    for (let i = 0; i < pts.length; i++) {
      const [px, pz] = pts[i];
      for (let k = 0; k < SEG; k++) {
        const a0 = (k / SEG) * tau;
        const a1 = ((k + 1) / SEG) * tau;
        out.push(px, y, pz, px + Math.cos(a1) * hw, y, pz + Math.sin(a1) * hw, px + Math.cos(a0) * hw, y, pz + Math.sin(a0) * hw);
      }
    }
  }

  function pushDashes(out, pts, y) {
    const period = 8.5;
    const onLen = 3.2;
    const hw = 0.11;
    let acc = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const [x1, z1] = pts[i];
      const [x2, z2] = pts[i + 1];
      const dx = x2 - x1;
      const dz = z2 - z1;
      const len = Math.hypot(dx, dz);
      if (len < 0.05) continue;
      const ux = dx / len;
      const uz = dz / len;
      const nx = -uz * hw;
      const nz = ux * hw;
      const segStart = acc;
      const segEnd = acc + len;
      let k = Math.ceil(segStart / period);
      for (; k * period < segEnd; k++) {
        const s0 = Math.max(segStart, k * period);
        const s1 = Math.min(segEnd, k * period + onLen);
        if (s1 - s0 < 0.05) continue;
        const t0 = (s0 - segStart) / len;
        const t1 = (s1 - segStart) / len;
        const ax = x1 + dx * t0;
        const az = z1 + dz * t0;
        const bx = x1 + dx * t1;
        const bz = z1 + dz * t1;
        out.push(ax + nx, y, az + nz, bx + nx, y, bz + nz, ax - nx, y, az - nz, ax - nx, y, az - nz, bx + nx, y, bz + nz, bx - nx, y, bz - nz);
      }
      acc = segEnd;
    }
  }

  function buildGroundDetails() {
    const flat = {
      park: { pos: [], mat: new THREE.MeshStandardMaterial({ color: 0x416b50, roughness: 1 }) },
      water: { pos: [], mat: new THREE.MeshStandardMaterial({ color: 0x366b9f, roughness: 0.3, metalness: 0.15 }) },
      sports: { pos: [], mat: new THREE.MeshStandardMaterial({ color: 0x8f6453, roughness: 1 }) },
      pedestrian: { pos: [], mat: new THREE.MeshStandardMaterial({ color: 0xa68f79, roughness: 0.96 }) },
      path: { pos: [], mat: new THREE.MeshStandardMaterial({ color: 0x9f8b77, roughness: 0.96, side: THREE.DoubleSide }) },
      road: { pos: [], mat: new THREE.MeshStandardMaterial({ color: 0x42485c, roughness: 0.96, side: THREE.DoubleSide }) },
      lane: { pos: [], mat: new THREE.MeshBasicMaterial({ color: 0xe6c167, side: THREE.DoubleSide, toneMapped: false }) },
    };

    for (const pl of data.plazas) {
      const b = flat[pl.kind];
      if (!b) continue;
      const y = pl.kind === 'park' ? LAYER.park : pl.kind === 'water' ? LAYER.water : pl.kind === 'sports' ? LAYER.sports : LAYER.plaza;
      pushShapeTriangles(b.pos, pl.outline, y);
    }

    for (const road of data.roads) {
      const bucket = road.cls === 'road' ? flat.road : flat.path;
      const y = road.cls === 'road' ? LAYER.road : LAYER.path;
      pushRibbon(bucket.pos, road.pts, road.width, y);
      if (road.cls === 'road' && road.width >= 10 && ['primary', 'secondary', 'tertiary'].includes(road.type)) {
        pushDashes(flat.lane.pos, road.pts, LAYER.lane);
      }
    }

    for (const key of Object.keys(flat)) {
      const b = flat[key];
      if (!b.pos.length) continue;
      const mesh = new THREE.Mesh(geometryFromPositions(b.pos, true), b.mat);
      mesh.receiveShadow = key !== 'lane' && key !== 'water';
      scene.add(mesh);
    }
  }

  function buildBuildings() {
    const anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    const facadeMats = PALETTES.map((_, i) => makeFacadeMaterial(i, anisotropy));
    const sideBuckets = PALETTES.map(() => ({ pos: [], nor: [], uv: [] }));
    const roofBuckets = ROOFS.map(() => ({ pos: [], nor: [] }));

    // Unit box template used for rooftop penthouses, water tanks and antennas.
    const unitBox = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();
    const boxPos = unitBox.attributes.position.array;
    const boxNor = unitBox.attributes.normal.array;
    const addRoofBox = (bucket, cx, cy, cz, sx, sy, sz) => {
      for (let i = 0; i < boxPos.length; i += 3) {
        bucket.pos.push(cx + boxPos[i] * sx, cy + boxPos[i + 1] * sy, cz + boxPos[i + 2] * sz);
        bucket.nor.push(boxNor[i], boxNor[i + 1], boxNor[i + 2]);
      }
    };

    for (const b of data.buildings) {
      const shapes = [new THREE.Shape(b.outline.map(([x, z]) => new THREE.Vector2(x, -z)))];
      let geo;
      try {
        geo = new THREE.ExtrudeGeometry(shapes, { depth: b.height, bevelEnabled: false, curveSegments: 1, steps: 1 });
      } catch (err) {
        continue;
      }
      geo.rotateX(-Math.PI / 2);
      const pos = geo.attributes.position.array;
      const nor = geo.attributes.normal.array;
      const pi = pickPalette(b.kind, b.id);
      const ri = pickRoof(b.kind, b.id);
      const sb = sideBuckets[pi];
      const rb = roofBuckets[ri];

      for (const grp of geo.groups) {
        const start = grp.start;
        const end = grp.start + grp.count;
        if (grp.materialIndex === 1) {
          for (let i = start; i < end; i++) {
            const x = pos[i * 3];
            const y = pos[i * 3 + 1];
            const z = pos[i * 3 + 2];
            sb.pos.push(x, y, z);
            sb.nor.push(nor[i * 3], nor[i * 3 + 1], nor[i * 3 + 2]);
            sb.uv.push((x + z) / TILE_U, y / TILE_V);
          }
        } else {
          for (let i = start; i < end; i++) {
            rb.pos.push(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
            rb.nor.push(nor[i * 3], nor[i * 3 + 1], nor[i * 3 + 2]);
          }
        }
      }
      geo.dispose();

      // Rooftop clutter (stair/elevator penthouse, water tank, antenna) makes the
      // skyline feel much more like a real city, especially for mid-rise villas.
      const area = b.area || 0;
      if (area >= 130 && b.height >= 12) {
        const rnd = mulberry32(hashStr(b.id + ':roof'));
        let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
        for (let k = 0; k < b.outline.length; k++) {
          const ox = b.outline[k][0], oz = b.outline[k][1];
          if (ox < minX) minX = ox;
          if (ox > maxX) maxX = ox;
          if (oz < minZ) minZ = oz;
          if (oz > maxZ) maxZ = oz;
        }
        const bw = maxX - minX, bd = maxZ - minZ;
        const bcx = (minX + maxX) / 2, bcz = (minZ + maxZ) / 2;
        const count = b.height >= 34 ? 2 : 1;
        for (let k = 0; k < count; k++) {
          let sx = clamp(Math.sqrt(area) * (0.16 + rnd() * 0.16), 2.0, 12);
          let sz = clamp(Math.sqrt(area) * (0.12 + rnd() * 0.13), 1.6, 9);
          sx = Math.min(sx, bw * (k === 0 ? 0.44 : 0.28));
          sz = Math.min(sz, bd * (k === 0 ? 0.44 : 0.28));
          if (sx < 1.4 || sz < 1.4) continue;
          const ox = (rnd() * 2 - 1) * Math.max(0, bw * 0.5 - sx * 0.5) * 0.5;
          const oz = (rnd() * 2 - 1) * Math.max(0, bd * 0.5 - sz * 0.5) * 0.5;
          const sy = b.height >= 34 ? 3.4 + rnd() * 1.8 : 2.2 + rnd() * 0.9;
          addRoofBox(rb, bcx + ox, b.height + sy / 2, bcz + oz, sx, sy, sz);
          if (k === 0 && b.height >= 42 && rnd() < 0.72) {
            addRoofBox(rb, bcx + ox, b.height + sy + 2.6, bcz + oz, 0.28, 5.2, 0.28);
          }
        }
      }
    }
    unitBox.dispose();

    sideBuckets.forEach((b, i) => {
      if (!b.pos.length) return;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(b.nor, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2));
      const mesh = new THREE.Mesh(geo, facadeMats[i]);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      scene.add(mesh);
    });

    roofBuckets.forEach((b, i) => {
      if (!b.pos.length) return;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(b.nor, 3));
      const mesh = new THREE.Mesh(
        geo,
        new THREE.MeshStandardMaterial({ color: ROOFS[i], roughness: 0.93, metalness: 0 })
      );
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      scene.add(mesh);
    });
  }

  /* ------------------------------ POI spatial grid ------------------------- */

  function buildPoiGrid() {
    state.poiGrid.clear();
    for (let i = 0; i < data.pois.length; i++) {
      const p = data.pois[i];
      const ax = p.anchor && p.anchor.x != null ? p.anchor.x : p.x;
      const az = p.anchor && p.anchor.z != null ? p.anchor.z : p.z;
      p.ax = ax;
      p.az = az;
      const gx = Math.floor(ax / POI_GRID_CELL);
      const gz = Math.floor(az / POI_GRID_CELL);
      const key = (gx + 1024) * 4096 + (gz + 1024);
      let list = state.poiGrid.get(key);
      if (!list) {
        list = [];
        state.poiGrid.set(key, list);
      }
      list.push(p);
    }
  }

  /** POIs whose label anchor lies within `radius` metres of (x, z). */
  function nearbyPois(x, z, radius) {
    const r = Math.ceil(radius / POI_GRID_CELL);
    const gx = Math.floor(x / POI_GRID_CELL);
    const gz = Math.floor(z / POI_GRID_CELL);
    const maxD2 = radius * radius;
    const out = [];
    for (let ix = gx - r; ix <= gx + r; ix++) {
      for (let iz = gz - r; iz <= gz + r; iz++) {
        const list = state.poiGrid.get((ix + 1024) * 4096 + (iz + 1024));
        if (!list) continue;
        for (let k = 0; k < list.length; k++) {
          const p = list[k];
          const dx = p.ax - x;
          const dz = p.az - z;
          const d2 = dx * dx + dz * dz;
          if (d2 <= maxD2) out.push({ p, d2 });
        }
      }
    }
    return out;
  }

  /* ------------------------------ dynamic 3D signs ------------------------- */

  /**
   * Thousands of Kakao places are mapped, so signboards are streamed instead of
   * baked into one giant texture: a pool of sign meshes always displays the
   * closest signed places around the player, each with its own small canvas
   * texture painted on demand.
   */
  function setupSigns() {
    state.signSlots = [];
    const geo = new THREE.PlaneGeometry(1, 1);
    // Every slot keeps a fixed-size canvas (384 x 56). Short names simply draw
    // into a narrower strip and texture.repeat trims the unused right side, so
    // textures never need re-allocation while walking around.
    for (let i = 0; i < SIGN_POOL; i++) {
      const canvas = document.createElement('canvas');
      canvas.width = 384;
      canvas.height = 56;
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      const mat = new THREE.MeshBasicMaterial({ map: tex });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      scene.add(mesh);
      state.signSlots.push({ canvas, ctx: canvas.getContext('2d'), tex, mesh, lastId: '', wPx: 0 });
    }
  }

  const SIGN_CANVAS_W = 384;

  function paintSign(slot, poi) {
    const cat = catOf(poi);
    const H = 56;
    const baseFont = 28;
    const g = slot.ctx;
    g.font = `700 ${baseFont}px ${LABEL_FONT}`;
    let tw = g.measureText(poi.name).width;
    const maxText = 304;
    let fontPx = baseFont;
    if (tw > maxText) {
      fontPx = Math.max(16, Math.floor((baseFont * maxText) / tw));
      g.font = `700 ${fontPx}px ${LABEL_FONT}`;
      tw = g.measureText(poi.name).width;
    }
    const w = Math.max(64, Math.min(SIGN_CANVAS_W, Math.ceil((tw + 36) / 2) * 2));
    g.clearRect(0, 0, SIGN_CANVAS_W, H);
    g.fillStyle = cat.color;
    g.fillRect(0, 0, w, H);
    const grad = g.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, 'rgba(255,255,255,0.26)');
    grad.addColorStop(0.5, 'rgba(255,255,255,0)');
    grad.addColorStop(1, 'rgba(0,0,0,0.22)');
    g.fillStyle = grad;
    g.fillRect(0, 0, w, H);
    g.strokeStyle = 'rgba(8,12,24,0.42)';
    g.lineWidth = 3;
    g.strokeRect(1.5, 1.5, w - 3, H - 3);
    g.font = `700 ${fontPx}px ${LABEL_FONT}`;
    g.fillStyle = '#0c1322';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(poi.name, w / 2, H / 2 + 2);
    slot.tex.repeat.x = w / SIGN_CANVAS_W;
    slot.tex.needsUpdate = true;
    slot.wPx = w;
  }

  function updateSigns(force = false) {
    if (!state.signSlots.length) return;
    const p = state.player;
    const key = Math.floor(p.x / 26) + ':' + Math.floor(p.z / 26);
    if (!force && key === state.signCellKey) return;
    state.signCellKey = key;
    const near = nearbyPois(p.x, p.z, SIGN_RANGE);
    const signed = [];
    for (let i = 0; i < near.length; i++) if (near[i].p.sign) signed.push(near[i]);
    signed.sort((a, b) => a.d2 - b.d2);
    const placed = [];
    let slotIdx = 0;
    for (let i = 0; i < signed.length && slotIdx < state.signSlots.length; i++) {
      const poi = signed[i].p;
      const s = poi.sign;
      // Skip signs that would cover an already-placed signboard on the same facade.
      const estW = Math.min(4.0, Math.max(0.95, poi.name.length * 0.24 + 0.75));
      let clash = false;
      for (let k = 0; k < placed.length; k++) {
        const q = placed[k];
        if (Math.abs(q.y - s.y) > 0.55) continue;
        if (q.nx * s.nx + q.nz * s.nz < 0.55) continue;
        const dx = q.x - s.x;
        const dz = q.z - s.z;
        const minD = (q.w + estW) * 0.48;
        if (dx * dx + dz * dz < minD * minD) {
          clash = true;
          break;
        }
      }
      if (clash) continue;
      placed.push({ x: s.x, z: s.z, y: s.y, nx: s.nx, nz: s.nz, w: estW });
      const slot = state.signSlots[slotIdx++];
      if (slot.lastId !== poi.id) {
        paintSign(slot, poi);
        slot.lastId = poi.id;
      }
      const wM = 0.6 * (slot.wPx / 56);
      placed[placed.length - 1].w = wM;
      slot.mesh.scale.set(wM, 0.6, 1);
      slot.mesh.position.set(s.x + s.nx * 0.12, s.y, s.z + s.nz * 0.12);
      slot.mesh.rotation.y = Math.atan2(s.nx, s.nz);
      slot.mesh.visible = true;
    }
    for (let i = slotIdx; i < state.signSlots.length; i++) {
      const slot = state.signSlots[i];
      if (slot.mesh.visible) slot.mesh.visible = false;
      slot.lastId = '';
    }
  }

  function buildProps() {
    const rnd = mulberry32(20261215);
    const trees = [];
    const lamps = [];
    const cars = [];
    const start = data.start;

    const roadDist = (r) => {
      const p = r.pts;
      const mid = p[Math.floor(p.length / 2)];
      return (
        Math.min(Math.hypot(p[0][0] - start.x, p[0][1] - start.z), Math.hypot(mid[0] - start.x, mid[1] - start.z)) +
        Math.hypot(p[p.length - 1][0] - start.x, p[p.length - 1][1] - start.z) * 0.35
      );
    };
    const sorted = (filter) => data.roads.filter(filter).sort((a, b) => roadDist(a) - roadDist(b));

    // Walks every segment of a road polyline, handing the callback a small cursor object.
    const segments = (road, fn) => {
      const pts = road.pts;
      let dist = 0;
      for (let i = 0; i < pts.length - 1; i++) {
        const x1 = pts[i][0];
        const z1 = pts[i][1];
        const x2 = pts[i + 1][0];
        const z2 = pts[i + 1][1];
        const dx = x2 - x1;
        const dz = z2 - z1;
        const len = Math.hypot(dx, dz);
        if (len < 0.05) continue;
        fn({ x1, z1, dx, dz, len, dist, nx: -dz / len, nz: dx / len });
        dist += len;
      }
    };

    // ---- trees: streets closest to the spawn first ----
    const treeRoads = sorted((r) => {
      if (r.pts.length < 2) return false;
      if (r.cls === 'path') return r.type === 'living_street' || r.type === 'pedestrian';
      return ['residential', 'primary', 'secondary', 'tertiary', 'service', 'busway'].includes(r.type) && r.width >= 5.4 && r.width <= 16;
    });
    for (const road of treeRoads) {
      if (trees.length >= PROPS_MAX_TREES) break;
      const isPath = road.cls === 'path';
      let next = 3 + rnd() * 7;
      segments(road, (s) => {
        while (next < s.dist + s.len && trees.length < PROPS_MAX_TREES) {
          const t = (next - s.dist) / s.len;
          const px = s.x1 + s.dx * t;
          const pz = s.z1 + s.dz * t;
          const baseOff = road.width / 2 + (isPath ? 1.8 : 1.6);
          const firstSide = rnd() < 0.5 ? 1 : -1;
          if (rnd() < 0.86) {
            for (const off of [baseOff, baseOff + 1.1]) {
              let placed = false;
              for (const side of [firstSide, -firstSide]) {
                const tx = px + s.nx * off * side;
                const tz = pz + s.nz * off * side;
                if (
                  inBounds(tx, tz, 10) &&
                  !collidesAt(tx, tz, 1.0) &&
                  !tooClose(trees, tx, tz, 4.6) &&
                  Math.hypot(tx - start.x, tz - start.z) > 12
                ) {
                  trees.push({ x: tx, z: tz, s: 0.8 + rnd() * 0.5, r: rnd() * tau, tone: Math.floor(rnd() * 5) });
                  placed = true;
                  break;
                }
              }
              if (placed) break;
            }
          }
          next += 10 + rnd() * 8;
        }
      });
    }

    // ---- street lamps ----
    const lampRoads = sorted((r) => r.cls === 'road' && ['primary', 'secondary', 'tertiary', 'residential', 'service'].includes(r.type) && r.pts.length >= 2);
    for (const road of lampRoads) {
      if (lamps.length >= PROPS_MAX_LAMPS) break;
      let next = 5 + rnd() * 10;
      segments(road, (s) => {
        while (next < s.dist + s.len && lamps.length < PROPS_MAX_LAMPS) {
          const t = (next - s.dist) / s.len;
          const px = s.x1 + s.dx * t;
          const pz = s.z1 + s.dz * t;
          const firstSide = lamps.length % 2 === 0 ? 1 : -1;
          for (const off of [road.width / 2 + 1.15, road.width / 2 + 0.7]) {
            let placed = false;
            for (const side of [firstSide, -firstSide]) {
              const lx = px + s.nx * off * side;
              const lz = pz + s.nz * off * side;
              if (inBounds(lx, lz, 10) && !collidesAt(lx, lz, 0.45) && !tooClose(lamps, lx, lz, 15) && Math.hypot(lx - start.x, lz - start.z) > 7) {
                lamps.push({ x: lx, z: lz });
                placed = true;
                break;
              }
            }
            if (placed) break;
          }
          next += 28 + rnd() * 14;
        }
      });
    }

    // ---- parked cars ----
    const carRoads = sorted((r) => r.cls === 'road' && ['residential', 'service', 'tertiary', 'secondary'].includes(r.type) && r.width >= 5.2 && r.width <= 14 && r.pts.length >= 2);
    for (const road of carRoads) {
      if (cars.length >= PROPS_MAX_CARS) break;
      let next = 8 + rnd() * 14;
      segments(road, (s) => {
        while (next < s.dist + s.len && cars.length < PROPS_MAX_CARS) {
          const t = (next - s.dist) / s.len;
          const px = s.x1 + s.dx * t;
          const pz = s.z1 + s.dz * t;
          const side = rnd() < 0.5 ? 1 : -1;
          const off = Math.max(0.9, road.width / 2 - 1.08);
          const cx = px + s.nx * off * side;
          const cz = pz + s.nz * off * side;
          if (
            inBounds(cx, cz, 14) &&
            !collidesAt(cx, cz, 1.9) &&
            !tooClose(cars, cx, cz, 10) &&
            Math.hypot(cx - start.x, cz - start.z) > 13
          ) {
            cars.push({
              x: cx,
              z: cz,
              rot: Math.atan2(s.dx / s.len, s.dz / s.len) + (side < 0 ? Math.PI : 0),
              color: CAR_COLORS[cars.length % CAR_COLORS.length],
            });
          }
          next += 24 + rnd() * 24;
        }
      });
    }

    state.treeCount = trees.length;
    state.lampCount = lamps.length;
    state.carCount = cars.length;
    state.trees = trees;
    state.lamps = lamps;
    state.cars = cars;

    // ---- trees (instanced trunks + crowns) ----
    if (trees.length) {
      const dummy = new THREE.Object3D();
      const trunkGeo = new THREE.CylinderGeometry(0.13, 0.2, 2.2, 6);
      trunkGeo.translate(0, 1.1, 0);
      const trunkMesh = new THREE.InstancedMesh(
        trunkGeo,
        new THREE.MeshStandardMaterial({ color: 0x5a4030, roughness: 1 }),
        trees.length
      );
      const crownGeo = new THREE.IcosahedronGeometry(1.32, 1);
      crownGeo.translate(0, 3.25, 0);
      const crownMesh = new THREE.InstancedMesh(
        crownGeo,
        new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92, metalness: 0, flatShading: true }),
        trees.length
      );
      const tones = ['#4a8a5a', '#589a62', '#3f7a52', '#6aa25a', '#8ba354'];
      const col = new THREE.Color();
      trees.forEach((t, i) => {
        dummy.position.set(t.x, LAYER.feet, t.z);
        dummy.rotation.set(0, t.r, 0);
        dummy.scale.set(t.s, t.s * (0.92 + (t.tone % 3) * 0.08), t.s);
        dummy.updateMatrix();
        trunkMesh.setMatrixAt(i, dummy.matrix);
        crownMesh.setMatrixAt(i, dummy.matrix);
        crownMesh.setColorAt(i, col.set(tones[t.tone]));
      });
      trunkMesh.castShadow = true;
      crownMesh.castShadow = true;
      crownMesh.receiveShadow = true;
      trunkMesh.instanceMatrix.needsUpdate = true;
      crownMesh.instanceMatrix.needsUpdate = true;
      if (crownMesh.instanceColor) crownMesh.instanceColor.needsUpdate = true;
      scene.add(trunkMesh, crownMesh);
    }

    // ---- street lamps (instanced poles + warm bulbs) ----
    if (lamps.length) {
      const dummy = new THREE.Object3D();
      const poleGeo = new THREE.CylinderGeometry(0.06, 0.09, 5.2, 6);
      poleGeo.translate(0, 2.6, 0);
      const poleMesh = new THREE.InstancedMesh(
        poleGeo,
        new THREE.MeshStandardMaterial({ color: 0x1d2330, roughness: 0.6, metalness: 0.5 }),
        lamps.length
      );
      const bulbGeo = new THREE.SphereGeometry(0.26, 10, 8);
      bulbGeo.translate(0, 5.38, 0);
      const bulbMesh = new THREE.InstancedMesh(
        bulbGeo,
        new THREE.MeshBasicMaterial({ color: 0xffd591, toneMapped: false }),
        lamps.length
      );
      lamps.forEach((l, i) => {
        dummy.position.set(l.x, LAYER.feet, l.z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        poleMesh.setMatrixAt(i, dummy.matrix);
        bulbMesh.setMatrixAt(i, dummy.matrix);
      });
      poleMesh.instanceMatrix.needsUpdate = true;
      bulbMesh.instanceMatrix.needsUpdate = true;
      poleMesh.castShadow = true;
      scene.add(poleMesh, bulbMesh);
    }

    // ---- parked cars ----
    if (cars.length) {
      const bodyGeo = new THREE.BoxGeometry(1.72, 0.5, 4.05);
      bodyGeo.translate(0, 0.6, 0);
      const cabinGeo = new THREE.BoxGeometry(1.52, 0.48, 2.0);
      cabinGeo.translate(0, 1.02, -0.12);
      const glassMat = new THREE.MeshStandardMaterial({ color: 0x172033, roughness: 0.2, metalness: 0.55 });
      const wheelMat = new THREE.MeshStandardMaterial({ color: 0x13151b, roughness: 0.9 });
      const wheelGeo = new THREE.CylinderGeometry(0.31, 0.31, 0.22, 10);
      wheelGeo.rotateZ(Math.PI / 2);
      const wheelPositions = [
        [0.82, 0.33, 1.25], [-0.82, 0.33, 1.25], [0.82, 0.33, -1.25], [-0.82, 0.33, -1.25],
      ];
      for (const c of cars) {
        const g = new THREE.Group();
        const bodyMat = new THREE.MeshStandardMaterial({ color: c.color, roughness: 0.35, metalness: 0.35 });
        const body = new THREE.Mesh(bodyGeo, bodyMat);
        body.castShadow = true;
        const cabin = new THREE.Mesh(cabinGeo, glassMat);
        cabin.castShadow = true;
        g.add(body, cabin);
        for (const wp of wheelPositions) {
          const w = new THREE.Mesh(wheelGeo, wheelMat);
          w.position.set(wp[0], wp[1], wp[2]);
          g.add(w);
        }
        g.position.set(c.x, LAYER.feet, c.z);
        g.rotation.y = c.rot;
        scene.add(g);
      }
    }
  }

  /* ------------------------------ NPC pedestrians ------------------------- */

  /** Builds walkable path polylines (cumulative lengths) for NPCs and cyclists. */
  function collectWalkPaths() {
    const anchors = [{ x: data.start.x, z: data.start.z }];
    if (data.spawns) {
      for (const key of Object.keys(data.spawns)) anchors.push({ x: data.spawns[key].x, z: data.spawns[key].z });
    }
    const allowed = ['living_street', 'pedestrian', 'footway', 'residential', 'service', 'cycleway', 'path', 'tertiary', 'secondary'];
    const paths = [];
    for (const road of data.roads) {
      if (!allowed.includes(road.type)) continue;
      const pts = road.pts;
      if (pts.length < 2) continue;
      const cum = [0];
      let total = 0;
      for (let i = 0; i < pts.length - 1; i++) {
        total += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
        cum.push(total);
      }
      if (total < 20) continue;
      let d = Infinity;
      for (const p of pts) {
        for (const a of anchors) {
          const dd = Math.hypot(p[0] - a.x, p[1] - a.z);
          if (dd < d) d = dd;
        }
      }
      if (d > 430) continue;
      paths.push({ pts, cum, total, d, width: road.width, type: road.type, cls: road.cls });
    }
    return paths;
  }

  function buildNpcs() {
    const rnd = mulberry32(77107);
    const paths = collectWalkPaths();
    const pool = paths
      .filter((p) => ['living_street', 'pedestrian', 'footway', 'residential'].includes(p.type) && p.total >= 26)
      .map((p) => ({ p, k: p.d + (hashStr(p.pts[0][0].toFixed(1) + ',' + p.pts[0][1].toFixed(1)) % 300) }))
      .sort((a, b) => a.k - b.k)
      .slice(0, 90)
      .map((x) => x.p);
    if (!pool.length) {
      state.npcs = [];
      return;
    }

    const presets = [
      { top: 0x3b82f6, pants: 0x1f2937, skin: 0xf1c27d, hair: 0x1f1612 },
      { top: 0xe85d75, pants: 0x2b3348, skin: 0xf5cfa4, hair: 0x2a1d17 },
      { top: 0x2fb98f, pants: 0x3a2f2a, skin: 0xe8b98a, hair: 0x120d0a },
      { top: 0xe9e9ea, pants: 0x334166, skin: 0xf1c27d, hair: 0x4a2f1f },
      { top: 0xf2c14e, pants: 0x2a2d3a, skin: 0xd9a06f, hair: 0x1a1410 },
      { top: 0x8b5cf6, pants: 0x222a3f, skin: 0xf5cfa4, hair: 0x2e2018 },
      { top: 0xef7d3c, pants: 0x1e2433, skin: 0xe8b98a, hair: 0x201713 },
      { top: 0x38bdf8, pants: 0x30364a, skin: 0xf1c27d, hair: 0x17110e },
      { top: 0x6488d8, pants: 0x2b2f3c, skin: 0xe6b58a, hair: 0x221813 },
      { top: 0xb5673f, pants: 0x232a3c, skin: 0xf1c27d, hair: 0x1b1410 },
    ];
    const geo = {
      leg: new THREE.CapsuleGeometry(0.075, 0.5, 3, 6),
      arm: new THREE.CapsuleGeometry(0.058, 0.36, 3, 6),
      torso: new THREE.CapsuleGeometry(0.18, 0.3, 4, 8),
      head: new THREE.SphereGeometry(0.145, 10, 8),
      hair: new THREE.SphereGeometry(0.153, 10, 8, 0, tau, 0, Math.PI * 0.56),
    };
    state.npcs = [];
    const N = NPC_COUNT;
    for (let i = 0; i < N; i++) {
      const path = pool[(i * 17 + 3) % pool.length];
      const preset = presets[i % presets.length];
      const mats = {
        top: new THREE.MeshStandardMaterial({ color: preset.top, roughness: 0.82 }),
        pants: new THREE.MeshStandardMaterial({ color: preset.pants, roughness: 0.86 }),
        skin: new THREE.MeshStandardMaterial({ color: preset.skin, roughness: 0.76 }),
        hair: new THREE.MeshStandardMaterial({ color: preset.hair, roughness: 0.9 }),
      };
      const group = new THREE.Group();
      const body = new THREE.Group();
      group.add(body);

      const legL = new THREE.Group();
      legL.position.set(0.082, 0.86, 0);
      const legMesh = new THREE.Mesh(geo.leg, mats.pants);
      legMesh.position.y = -0.34;
      legMesh.castShadow = true;
      legL.add(legMesh);
      const legR = legL.clone();
      legR.position.x = -0.082;

      const torso = new THREE.Mesh(geo.torso, mats.top);
      torso.position.y = 1.14;
      torso.scale.set(1, 1, 0.72);
      torso.castShadow = true;

      const armL = new THREE.Group();
      armL.position.set(0.235, 1.36, 0);
      const armMesh = new THREE.Mesh(geo.arm, mats.top);
      armMesh.position.y = -0.24;
      armMesh.castShadow = true;
      armL.add(armMesh);
      armL.rotation.z = 0.08;
      const armR = armL.clone();
      armR.position.x = -0.235;
      armR.rotation.z = -0.08;

      const head = new THREE.Mesh(geo.head, mats.skin);
      head.position.y = 1.6;
      head.castShadow = true;
      const hair = new THREE.Mesh(geo.hair, mats.hair);
      hair.position.set(0, 1.61, -0.01);
      hair.castShadow = true;

      body.add(legL, legR, torso, armL, armR, head, hair);
      const scale = 0.9 + rnd() * 0.14;
      group.scale.setScalar(scale);
      scene.add(group);

      const npc = {
        group, body, legL, legR, armL, armR,
        pts: path.pts, cum: path.cum, total: path.total,
        s: 2 + rnd() * Math.max(1, path.total - 4),
        dir: rnd() < 0.5 ? 1 : -1,
        speed: 1.05 + rnd() * 0.65,
        lane: (rnd() * 2 - 1) * Math.min(1.4, path.width * 0.24),
        yaw: 0,
        phase: rnd() * tau,
      };
      npc.dir = npc.s > path.total * 0.5 ? -1 : 1;
      state.npcs.push(npc);
    }
  }

  function npcPose(npc, out) {
    const { pts, cum, s } = npc;
    let lo = 0;
    let hi = cum.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] <= s) lo = mid;
      else hi = mid;
    }
    const segLen = Math.max(1e-4, cum[hi] - cum[lo]);
    const t = clamp((s - cum[lo]) / segLen, 0, 1);
    const ax = pts[lo][0];
    const az = pts[lo][1];
    const dx = pts[hi][0] - ax;
    const dz = pts[hi][1] - az;
    const nx = -dz / segLen;
    const nz = dx / segLen;
    out.x = ax + dx * t + nx * npc.lane;
    out.z = az + dz * t + nz * npc.lane;
    out.ux = dx / segLen;
    out.uz = dz / segLen;
  }

  const _npcPose = { x: 0, z: 0, ux: 0, uz: 1 };

  function updateNpcs(dt) {
    if (!state.npcs) return;
    for (const npc of state.npcs) {
      npc.s += npc.dir * npc.speed * dt;
      if (npc.s >= npc.total) {
        npc.s = npc.total;
        npc.dir = -1;
      } else if (npc.s <= 0) {
        npc.s = 0;
        npc.dir = 1;
      }
      npcPose(npc, _npcPose);
      npc.group.position.set(_npcPose.x, LAYER.feet, _npcPose.z);
      const targetYaw = Math.atan2(_npcPose.ux * npc.dir, _npcPose.uz * npc.dir);
      npc.yaw = dampAngle(npc.yaw, targetYaw, 7, dt);
      npc.group.rotation.y = npc.yaw;
      npc.phase += dt * npc.speed * 4.4;
      const sw = Math.sin(npc.phase) * 0.52;
      npc.legL.rotation.x = sw;
      npc.legR.rotation.x = -sw;
      npc.armL.rotation.x = -sw * 0.72;
      npc.armR.rotation.x = sw * 0.72;
      npc.body.position.y = Math.abs(Math.cos(npc.phase)) * 0.035;
    }
  }

  /* ------------------------------ cyclists -------------------------------- */

  function buildCyclists() {
    const rnd = mulberry32(52041);
    const paths = collectWalkPaths();
    const bikeTypes = ['cycleway', 'pedestrian', 'living_street', 'residential', 'service', 'secondary', 'tertiary', 'footway'];
    const pool = paths
      .filter((p) => bikeTypes.includes(p.type) && p.total >= 46 && p.total <= 1400)
      .map((p) => ({ p, k: p.d + (hashStr(p.pts[0][0].toFixed(1) + '|' + p.pts[0][1].toFixed(1)) % 340) }))
      .sort((a, b) => a.k - b.k)
      .slice(0, 80)
      .map((x) => x.p);
    state.cyclists = [];
    if (!pool.length) return;

    const jersey = [0x2f7df6, 0xe8556f, 0x22b58b, 0xf7f7f7, 0xf2b93b, 0x8b5cf6, 0xff7a3d, 0x2dd4bf, 0xec4899, 0x84cc16];
    const frameColors = [0xd94848, 0x2d6cdf, 0x2c3038, 0xf1f1f1, 0xf2b93b, 0x2aa78f, 0xe27a3a, 0x7c4dff];
    const helmetColors = [0xffffff, 0xffd447, 0xff5d6c, 0x52b6ff, 0x2fb98f, 0x1d2330];

    const wheelGeo = new THREE.TorusGeometry(0.33, 0.038, 8, 18);
    wheelGeo.rotateY(Math.PI / 2); // ring in the YZ plane → rolls along +Z when spun around X
    const tireMat = new THREE.MeshStandardMaterial({ color: 0x15171d, roughness: 0.85 });
    const metalMat = new THREE.MeshStandardMaterial({ color: 0x9aa3b5, roughness: 0.35, metalness: 0.65 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x1d2029, roughness: 0.7 });
    const tubeGeoCache = new Map();
    const tubeGeo = (len, r) => {
      const key = len.toFixed(2) + ':' + r.toFixed(3);
      let g = tubeGeoCache.get(key);
      if (!g) {
        g = new THREE.CylinderGeometry(r, r, len, 6, 1);
        tubeGeoCache.set(key, g);
      }
      return g;
    };
    const _a = new THREE.Vector3();
    const _b = new THREE.Vector3();
    const _d = new THREE.Vector3();
    const _q = new THREE.Quaternion();
    const _up = new THREE.Vector3(0, 1, 0);
    function tube(parent, ax, ay, az, bx, by, bz, r, mat) {
      _d.set(bx - ax, by - ay, bz - az);
      const len = _d.length();
      const m = new THREE.Mesh(tubeGeo(len, r), mat);
      m.position.set((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2);
      _q.setFromUnitVectors(_up, _d.normalize());
      m.quaternion.copy(_q);
      m.castShadow = true;
      parent.add(m);
      return m;
    }

    const riderGeo = {
      torso: new THREE.CapsuleGeometry(0.17, 0.3, 4, 8),
      arm: new THREE.CapsuleGeometry(0.055, 0.34, 3, 6),
      leg: new THREE.CapsuleGeometry(0.072, 0.48, 3, 6),
      head: new THREE.SphereGeometry(0.14, 12, 10),
      helmet: new THREE.SphereGeometry(0.158, 12, 8, 0, tau, 0, Math.PI * 0.56),
      saddle: new THREE.BoxGeometry(0.15, 0.05, 0.3),
    };

    for (let i = 0; i < CYCLIST_COUNT; i++) {
      const path = pool[(i * 13 + 5) % pool.length];
      const jc = jersey[i % jersey.length];
      const topMat = new THREE.MeshStandardMaterial({ color: jc, roughness: 0.8 });
      const pantsMat = new THREE.MeshStandardMaterial({ color: 0x252b3d, roughness: 0.86 });
      const skinMat = new THREE.MeshStandardMaterial({ color: 0xf0c08a, roughness: 0.76 });
      const frameMat = new THREE.MeshStandardMaterial({ color: frameColors[i % frameColors.length], roughness: 0.42, metalness: 0.35 });
      const helmetMat = new THREE.MeshStandardMaterial({ color: helmetColors[i % helmetColors.length], roughness: 0.45 });
      const packMat = new THREE.MeshStandardMaterial({ color: [0x334155, 0x7c2d12, 0x1f4d3a, 0x3f3f46][i % 4], roughness: 0.85 });

      const group = new THREE.Group();
      const lean = new THREE.Group(); // slight tilt into turns / sway
      group.add(lean);

      // --- bicycle (forward = +Z) ---
      const frontWheel = new THREE.Mesh(wheelGeo, tireMat);
      frontWheel.position.set(0, 0.35, 0.6);
      frontWheel.castShadow = true;
      const rearWheel = new THREE.Mesh(wheelGeo, tireMat);
      rearWheel.position.set(0, 0.35, -0.6);
      rearWheel.castShadow = true;
      lean.add(frontWheel, rearWheel);

      // frame points
      const R = [0, 0.35, -0.6]; // rear axle
      const B = [0, 0.37, -0.06]; // bottom bracket
      const S = [0, 1.0, -0.26]; // seat cluster
      const H = [0, 1.0, 0.44]; // head tube top
      const F = [0, 0.35, 0.6]; // front axle
      tube(lean, ...R, ...B, 0.022, frameMat);
      tube(lean, ...R, ...S, 0.02, frameMat);
      tube(lean, ...B, ...S, 0.026, frameMat);
      tube(lean, ...S, ...H, 0.026, frameMat);
      tube(lean, ...B, ...H, 0.028, frameMat);
      tube(lean, ...H, ...F, 0.022, frameMat);
      tube(lean, 0, 1.0, 0.44, 0, 1.07, 0.48, 0.02, metalMat);
      tube(lean, -0.27, 1.07, 0.48, 0.27, 1.07, 0.48, 0.02, darkMat); // handlebar
      tube(lean, 0, 0.37, -0.06, 0.09, 0.52, -0.02, 0.014, metalMat); // crank arm
      tube(lean, 0, 0.37, -0.06, -0.09, 0.22, -0.1, 0.014, metalMat);
      tube(lean, 0, 1.0, -0.26, 0, 1.06, -0.3, 0.018, metalMat); // seat post
      const saddle = new THREE.Mesh(riderGeo.saddle, darkMat);
      saddle.position.set(0, 1.08, -0.3);
      saddle.castShadow = true;
      lean.add(saddle);
      // front basket / rack box for a bit of character
      if (i % 2 === 0) {
        const basket = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.2, 0.24), new THREE.MeshStandardMaterial({ color: 0x5b6474, roughness: 0.7, metalness: 0.2 }));
        basket.position.set(0, 0.92, 0.64);
        basket.castShadow = true;
        lean.add(basket);
      }

      // --- rider ---
      const rider = new THREE.Group();
      rider.position.set(0, 1.08, -0.22);
      rider.rotation.x = 0.52; // lean toward the handlebar
      lean.add(rider);
      const torso = new THREE.Mesh(riderGeo.torso, topMat);
      torso.position.y = 0.3;
      torso.scale.set(1, 1, 0.74);
      torso.castShadow = true;
      rider.add(torso);
      const pack = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.34, 0.14), packMat);
      pack.position.set(0, 0.34, -0.2);
      pack.castShadow = true;
      rider.add(pack);
      const head = new THREE.Mesh(riderGeo.head, skinMat);
      head.position.y = 0.72;
      head.castShadow = true;
      rider.add(head);
      const helmet = new THREE.Mesh(riderGeo.helmet, helmetMat);
      helmet.position.set(0, 0.74, -0.005);
      helmet.castShadow = true;
      rider.add(helmet);

      function makeRiderArm(side) {
        const g = new THREE.Group();
        g.position.set(0.19 * side, 0.5, 0.02);
        const m = new THREE.Mesh(riderGeo.arm, topMat);
        m.position.y = -0.2;
        m.castShadow = true;
        g.add(m);
        // reach forward/down toward the handlebar
        g.rotation.x = -1.25;
        g.rotation.z = 0.16 * side;
        rider.add(g);
        return g;
      }
      const armL = makeRiderArm(1);
      const armR = makeRiderArm(-1);

      const legL = new THREE.Group();
      legL.position.set(0.09, 0.02, 0);
      const legMeshL = new THREE.Mesh(riderGeo.leg, pantsMat);
      legMeshL.position.y = -0.3;
      legMeshL.castShadow = true;
      legL.add(legMeshL);
      const legR = legL.clone();
      legR.position.x = -0.09;
      rider.add(legL, legR);

      const scale = 0.95 + rnd() * 0.08;
      group.scale.setScalar(scale);
      scene.add(group);

      const c = {
        group, lean, frontWheel, rearWheel, rider, legL, legR, armL, armR,
        pts: path.pts, cum: path.cum, total: path.total,
        s: 3 + rnd() * Math.max(1, path.total - 6),
        dir: rnd() < 0.5 ? 1 : -1,
        speed: 4.2 + rnd() * 1.9,
        lane: (rnd() < 0.5 ? 1 : -1) * clamp(path.width * 0.26, 0.7, 2.2),
        yaw: 0,
        phase: rnd() * tau,
        sway: rnd() * tau,
      };
      c.dir = c.s > path.total * 0.5 ? -1 : 1;
      state.cyclists.push(c);
    }
  }

  function updateCyclists(dt) {
    if (!state.cyclists) return;
    for (const c of state.cyclists) {
      c.s += c.dir * c.speed * dt;
      if (c.s >= c.total) {
        c.s = c.total;
        c.dir = -1;
      } else if (c.s <= 0) {
        c.s = 0;
        c.dir = 1;
      }
      npcPose(c, _npcPose);
      c.group.position.set(_npcPose.x, LAYER.feet, _npcPose.z);
      const targetYaw = Math.atan2(_npcPose.ux * c.dir, _npcPose.uz * c.dir);
      c.yaw = dampAngle(c.yaw, targetYaw, 6, dt);
      c.group.rotation.y = c.yaw;
      // spinning wheels (rotation.x rolls the wheel torus along +Z)
      const spin = (c.speed / 0.33) * dt;
      c.frontWheel.rotation.x += spin;
      c.rearWheel.rotation.x += spin;
      // pedalling
      c.phase += dt * c.speed * 2.1;
      const pedal = Math.sin(c.phase) * 0.42;
      c.legL.rotation.x = pedal;
      c.legR.rotation.x = -pedal;
      c.sway += dt * 1.7;
      c.lean.rotation.z = Math.sin(c.sway) * 0.025;
      c.rider.rotation.z = Math.sin(c.sway + 0.6) * 0.035;
    }
  }

  function buildCharacter() {
    const mats = {
      jacket: new THREE.MeshStandardMaterial({ color: 0xff8a3d, roughness: 0.72, metalness: 0.04 }),
      jacketDark: new THREE.MeshStandardMaterial({ color: 0xe06d26, roughness: 0.76 }),
      pants: new THREE.MeshStandardMaterial({ color: 0x2c3552, roughness: 0.86 }),
      shoe: new THREE.MeshStandardMaterial({ color: 0xf1f1f1, roughness: 0.6 }),
      skin: new THREE.MeshStandardMaterial({ color: 0xf0c08a, roughness: 0.76 }),
      hair: new THREE.MeshStandardMaterial({ color: 0x2b1d17, roughness: 0.86 }),
      pack: new THREE.MeshStandardMaterial({ color: 0x34476e, roughness: 0.8 }),
      dark: new THREE.MeshStandardMaterial({ color: 0x181b25, roughness: 0.55 }),
    };
    const root = new THREE.Group();
    const body = new THREE.Group();
    root.add(body);

    function makeLeg(side) {
      const g = new THREE.Group();
      g.position.set(0.115 * side, 0.94, 0);
      const leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 0.6, 4, 8), mats.pants);
      leg.position.y = -0.4;
      leg.castShadow = true;
      const shoe = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.11, 0.3), mats.shoe);
      shoe.position.set(0, -0.865, 0.05);
      shoe.castShadow = true;
      g.add(leg, shoe);
      body.add(g);
      return g;
    }
    const legL = makeLeg(1);
    const legR = makeLeg(-1);

    const upper = new THREE.Group();
    upper.position.y = 0.98;
    body.add(upper);

    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.205, 0.33, 6, 12), mats.jacket);
    torso.position.y = 0.3;
    torso.scale.set(1, 1, 0.74);
    torso.castShadow = true;
    upper.add(torso);

    const belt = new THREE.Mesh(new THREE.CylinderGeometry(0.205, 0.215, 0.1, 12), mats.jacketDark);
    belt.position.y = 0.02;
    belt.scale.z = 0.74;
    upper.add(belt);

    const pack = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.4, 0.16), mats.pack);
    pack.position.set(0, 0.33, -0.21);
    pack.castShadow = true;
    upper.add(pack);
    const packPocket = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.17, 0.06), mats.jacketDark);
    packPocket.position.set(0, 0.24, -0.305);
    upper.add(packPocket);

    function makeArm(side) {
      const g = new THREE.Group();
      g.position.set(0.285 * side, 0.52, 0);
      const arm = new THREE.Mesh(new THREE.CapsuleGeometry(0.07, 0.42, 4, 8), mats.jacket);
      arm.position.y = -0.25;
      arm.castShadow = true;
      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.075, 10, 8), mats.skin);
      hand.position.y = -0.53;
      hand.castShadow = true;
      g.add(arm, hand);
      g.rotation.z = 0.1 * side;
      upper.add(g);
      return g;
    }
    const armL = makeArm(1);
    const armR = makeArm(-1);

    const head = new THREE.Group();
    head.position.y = 0.84;
    upper.add(head);
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.08, 0.1, 8), mats.skin);
    neck.position.y = -0.1;
    head.add(neck);
    const skull = new THREE.Mesh(new THREE.SphereGeometry(0.17, 16, 12), mats.skin);
    skull.scale.set(0.95, 1.06, 0.98);
    skull.castShadow = true;
    head.add(skull);
    const hair = new THREE.Mesh(
      new THREE.SphereGeometry(0.178, 16, 12, 0, tau, 0, Math.PI * 0.58),
      mats.hair
    );
    hair.position.set(0, 0.02, -0.012);
    hair.scale.set(1.0, 1.05, 1.03);
    hair.castShadow = true;
    head.add(hair);
    const fringe = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.07, 0.06), mats.hair);
    fringe.position.set(0.02, 0.105, 0.145);
    fringe.rotation.x = 0.25;
    head.add(fringe);
    for (const sx of [-1, 1]) {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.018, 8, 6), mats.dark);
      eye.position.set(0.06 * sx, 0.01, 0.158);
      head.add(eye);
    }

    root.scale.setScalar(0.96);
    scene.add(root);
    state.parts = { root, body, legL, legR, upper, armL, armR, head };
  }

  function buildBeacon() {
    beacon = new THREE.Group();
    const beamMat = new THREE.MeshBasicMaterial({
      color: 0xffd447, transparent: true, opacity: 0.26, depthWrite: false, blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide, toneMapped: false,
    });
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 46, 10, 1, true), beamMat);
    beam.position.y = 23;
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffd447, transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide, toneMapped: false,
    });
    const ring = new THREE.Mesh(new THREE.RingGeometry(1.05, 1.42, 36), ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.12;
    const gemMat = new THREE.MeshBasicMaterial({ color: 0xffd447, toneMapped: false });
    const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.42, 0), gemMat);
    gem.position.y = 6;
    beacon.add(beam, ring, gem);
    beacon.visible = false;
    scene.add(beacon);
    beaconMats = { beamMat, ringMat, gemMat, ring, beam, gem };
  }

  /* ------------------------------ labels ---------------------------------- */

  /* ------------------------------ pooled DOM labels ------------------------ */

  function setupLabels() {
    state.labelSlots = [];
    state.labelWidths.clear();
    state.labelCtx = document.createElement('canvas').getContext('2d');
    for (let i = 0; i < LABEL_POOL; i++) {
      const el = document.createElement('div');
      el.className = 'shop-label';
      const dot = document.createElement('i');
      dot.setAttribute('aria-hidden', 'true');
      const span = document.createElement('span');
      el.append(dot, span);
      dom.labels.appendChild(el);
      state.labelSlots.push({ el, dot, span, sig: '', shown: false });
    }
  }

  function measureLabelWidth(text, kind) {
    // kind: 'poi' | 'target' | 'major' | 'building' | 'custom'
    let fontPx = 12;
    let weight = 650;
    let extra = 27; // dot 6 + gap 5 + padding 14 + border 2
    if (kind === 'major') { fontPx = 12.5; weight = 700; extra = 23; }
    else if (kind === 'building') { fontPx = 11; weight = 600; extra = 19; }
    else if (kind === 'custom') { fontPx = 12; weight = 800; extra = 23; }
    else if (kind === 'target') { fontPx = 12; weight = 800; extra = 27; }
    const key = kind + '|' + text;
    const cached = state.labelWidths.get(key);
    if (cached != null) return cached;
    const ctx = state.labelCtx;
    ctx.font = `${weight} ${fontPx}px ${LABEL_FONT}`;
    const w = Math.ceil(ctx.measureText(text).width) + extra;
    if (state.labelWidths.size > 5000) state.labelWidths.clear();
    state.labelWidths.set(key, w);
    return w;
  }

  /* ------------------------------ minimap --------------------------------- */

  function buildMinimap() {
    const canvasEl = dom.minimap;
    if (!canvasEl) return;
    const cw = canvasEl.width;
    const ch = canvasEl.height;
    const b = data.bounds;
    const pad = 10;
    const scale = Math.min((cw - pad * 2) / (b.maxX - b.minX), (ch - pad * 2) / (b.maxZ - b.minZ));
    const ox = (cw - (b.maxX - b.minX) * scale) / 2 - b.minX * scale;
    const oy = (ch - (b.maxZ - b.minZ) * scale) / 2 - b.minZ * scale;
    minimapLayout = { cw, ch, scale, ox, oy };
    const mx = (x) => x * scale + ox;
    const my = (z) => z * scale + oy;

    const off = document.createElement('canvas');
    off.width = cw;
    off.height = ch;
    const g = off.getContext('2d');
    g.fillStyle = '#0c1324';
    g.fillRect(0, 0, cw, ch);

    // parks / water / plazas
    for (const pl of data.plazas) {
      const outline = pl.outline;
      if (!outline || outline.length < 3) continue;
      g.beginPath();
      g.moveTo(mx(outline[0][0]), my(outline[0][1]));
      for (let i = 1; i < outline.length; i++) g.lineTo(mx(outline[i][0]), my(outline[i][1]));
      g.closePath();
      g.fillStyle =
        pl.kind === 'park' ? '#1e4336' : pl.kind === 'water' ? '#1c4874' : pl.kind === 'sports' ? '#5a4138' : '#423b33';
      g.fill();
    }

    // roads & paths
    g.lineCap = 'round';
    g.lineJoin = 'round';
    for (const pass of ['path', 'road']) {
      for (const road of data.roads) {
        if (road.cls !== pass) continue;
        g.beginPath();
        g.moveTo(mx(road.pts[0][0]), my(road.pts[0][1]));
        for (let i = 1; i < road.pts.length; i++) g.lineTo(mx(road.pts[i][0]), my(road.pts[i][1]));
        g.lineWidth = Math.max(pass === 'road' ? 1.6 : 1.0, road.width * scale);
        g.strokeStyle = pass === 'road' ? '#3a425c' : '#7a6959';
        g.stroke();
      }
    }

    // buildings
    for (const bd of data.buildings) {
      const o = bd.outline;
      g.beginPath();
      g.moveTo(mx(o[0][0]), my(o[0][1]));
      for (let i = 1; i < o.length; i++) g.lineTo(mx(o[i][0]), my(o[i][1]));
      g.closePath();
      g.fillStyle = bd.name ? 'rgba(170,182,208,0.92)' : 'rgba(128,142,170,0.78)';
      g.fill();
    }

    // POI dots (sampled so the small map stays readable with 10k+ places)
    const keepCats = new Set(['parking', 'public', 'culture', 'stay']);
    g.globalAlpha = 0.82;
    for (let i = 0; i < data.pois.length; i++) {
      const p = data.pois[i];
      if (i % 8 !== 0 && !keepCats.has(p.cat)) continue;
      const cat = CITY_CATS[p.cat] || CAT_FALLBACK;
      g.beginPath();
      g.arc(mx(p.x), my(p.z), 1.5, 0, tau);
      g.fillStyle = cat.color;
      g.fill();
    }
    g.globalAlpha = 1;

    minimapStatic = off;
    mmCtx = canvasEl.getContext('2d');
  }

  function drawMinimap(now) {
    if (!mmCtx || !minimapStatic || !minimapLayout) return;
    const { cw, ch, scale, ox, oy } = minimapLayout;
    const mx = (x) => x * scale + ox;
    const my = (z) => z * scale + oy;
    const p = state.player;

    mmCtx.clearRect(0, 0, cw, ch);
    mmCtx.drawImage(minimapStatic, 0, 0);

    // camera view cone
    const px = mx(p.x);
    const py = my(p.z);
    const viewAngle = Math.atan2(-Math.sin(state.camYaw), -Math.cos(state.camYaw)); // canvas angle (x right, y down = z)
    mmCtx.save();
    mmCtx.beginPath();
    mmCtx.moveTo(px, py);
    mmCtx.arc(px, py, 52, viewAngle - 0.52, viewAngle + 0.52);
    mmCtx.closePath();
    const grad = mmCtx.createRadialGradient(px, py, 2, px, py, 52);
    grad.addColorStop(0, 'rgba(255, 232, 180, 0.38)');
    grad.addColorStop(1, 'rgba(255, 232, 180, 0)');
    mmCtx.fillStyle = grad;
    mmCtx.fill();
    mmCtx.restore();

    // click-to-move ping ripple
    if (state.mmPing) {
      const age = now - state.mmPing.t0;
      if (age > 700) {
        state.mmPing = null;
      } else {
        const e = age / 700;
        const gx = mx(state.mmPing.x);
        const gy = my(state.mmPing.z);
        mmCtx.beginPath();
        mmCtx.arc(gx, gy, 4 + e * 24, 0, tau);
        mmCtx.strokeStyle = `rgba(255, 210, 122, ${(1 - e).toFixed(3)})`;
        mmCtx.lineWidth = 1 + 3 * (1 - e);
        mmCtx.stroke();
        mmCtx.beginPath();
        mmCtx.arc(gx, gy, 4, 0, tau);
        mmCtx.fillStyle = '#ffd27a';
        mmCtx.fill();
      }
    }

    // waypoint pulse (shop POI or custom address / road target)
    const wp = activeTarget();
    if (wp) {
      const tx = mx(wp.x);
      const ty = my(wp.z);
      const wpColor = state.targetPoi
        ? catOf(state.targetPoi).color
        : (state.customTarget && state.customTarget.color) || '#ffd27a';
      const pulse = (now % 1400) / 1400;
      mmCtx.beginPath();
      mmCtx.arc(tx, ty, 4 + pulse * 12, 0, tau);
      mmCtx.strokeStyle = wpColor;
      mmCtx.globalAlpha = 1 - pulse;
      mmCtx.lineWidth = 2.5;
      mmCtx.stroke();
      mmCtx.globalAlpha = 1;
      mmCtx.beginPath();
      mmCtx.arc(tx, ty, 4.2, 0, tau);
      mmCtx.fillStyle = wpColor;
      mmCtx.fill();
      mmCtx.strokeStyle = '#0b1120';
      mmCtx.lineWidth = 1.5;
      mmCtx.stroke();
    }

    // player marker (triangle pointing along facing direction)
    const dirX = Math.sin(p.yaw);
    const dirY = Math.cos(p.yaw);
    mmCtx.save();
    mmCtx.translate(px, py);
    mmCtx.rotate(Math.atan2(dirY, dirX) + Math.PI / 2);
    mmCtx.beginPath();
    mmCtx.arc(0, 0, 11, 0, tau);
    mmCtx.fillStyle = 'rgba(255, 138, 61, 0.22)';
    mmCtx.fill();
    mmCtx.beginPath();
    mmCtx.moveTo(0, -8.5);
    mmCtx.lineTo(6, 6);
    mmCtx.lineTo(0, 3);
    mmCtx.lineTo(-6, 6);
    mmCtx.closePath();
    mmCtx.fillStyle = '#ff9a4d';
    mmCtx.fill();
    mmCtx.strokeStyle = '#fff6e8';
    mmCtx.lineWidth = 2;
    mmCtx.stroke();
    mmCtx.restore();
  }

  /* ------------------------------ minimap size & teleport ------------------ */

  function mmMaxSize() {
    const w = window.innerWidth || 1440;
    const h = window.innerHeight || 900;
    return Math.max(170, Math.min(MM_MAX, w - 16, h * 0.56));
  }

  function applyMinimapSize(size, save = true) {
    if (!dom.minimapPanel) return;
    if (size == null) {
      dom.minimapPanel.style.removeProperty('--mm-size');
      state.minimapSize = null;
      if (save) {
        try {
          localStorage.removeItem(MM_STORE_KEY);
        } catch (err) {
          /* ignore */
        }
      }
      return;
    }
    const clamped = Math.round(clamp(size, MM_MIN, mmMaxSize()));
    state.minimapSize = clamped;
    dom.minimapPanel.style.setProperty('--mm-size', clamped + 'px');
    if (save) {
      try {
        localStorage.setItem(MM_STORE_KEY, String(clamped));
      } catch (err) {
        /* ignore */
      }
    }
  }

  function restoreMinimapSize() {
    try {
      const raw = localStorage.getItem(MM_STORE_KEY);
      if (!raw) return;
      const v = parseFloat(raw);
      if (Number.isFinite(v)) applyMinimapSize(v, false);
    } catch (err) {
      /* ignore */
    }
  }

  /**
   * Jumps the character to (x, z) — used by minimap clicks and the waypoint
   * "바로이동" button. Building footprints are nudged to the nearest free spot;
   * the camera snaps along (keeping the current viewing angle) to avoid a long
   * fly-through across the city.
   */
  function teleportPlayerTo(x, z) {
    const p = state.player;
    let tx = clamp(x, state.bounds.minX + 9, state.bounds.maxX - 9);
    let tz = clamp(z, state.bounds.minZ + 9, state.bounds.maxZ - 9);
    if (collidesAt(tx, tz, PLAYER_RADIUS + 0.06)) {
      let best = null;
      let bestD = Infinity;
      for (let r = 1.4; r <= 40; r += 1.4) {
        for (let k = 0; k < 16; k++) {
          const a = (k / 16) * tau + r * 0.41;
          const nx = tx + Math.cos(a) * r;
          const nz = tz + Math.sin(a) * r;
          if (!inBounds(nx, nz, 9) || collidesAt(nx, nz, PLAYER_RADIUS + 0.06)) continue;
          const dd = Math.hypot(nx - tx, nz - tz);
          if (dd < bestD) {
            bestD = dd;
            best = { x: nx, z: nz };
          }
        }
      }
      if (best) {
        tx = best.x;
        tz = best.z;
      }
    }
    p.x = tx;
    p.z = tz;
    p.y = 0;
    p.vx = 0;
    p.vz = 0;
    p.vy = 0;
    p.grounded = true;
    state.camPan.x = 0;
    state.camPan.z = 0;
    state.camTarget.set(tx, 1.52, tz);
    const cp = Math.cos(state.camPitch);
    const sp = Math.sin(state.camPitch);
    const ox = Math.sin(state.camYaw) * cp;
    const oy = sp;
    const oz = Math.cos(state.camYaw) * cp;
    let dist = state.camDist;
    for (let f = 1; f >= 0.2; f -= 0.08) {
      const cx = tx + ox * state.camDist * f;
      const cy = 1.52 + oy * state.camDist * f;
      const cz = tz + oz * state.camDist * f;
      if (cy > 0.75 && !buildingBlocking(cx, cz, cy - 0.25)) {
        dist = state.camDist * f;
        break;
      }
      dist = state.camDist * 0.2;
    }
    camera.position.set(tx + ox * dist, Math.max(0.75, 1.52 + oy * dist), tz + oz * dist);
    camera.lookAt(state.camTarget);
    state.mmPing = { x: tx, z: tz, t0: performance.now() };
    updateCharacter(performance.now());
    lastTime = performance.now();
    updateSigns(true);
    updateHud(1, performance.now());
  }

  function bindMinimapControls() {
    const canvasEl = dom.minimap;
    const handle = dom.minimapResize;
    if (!canvasEl) return;

    // Click / tap the minimap to jump straight to that spot.
    canvasEl.addEventListener('click', (e) => {
      if (!active || !minimapLayout) return;
      const rect = canvasEl.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const px = ((e.clientX - rect.left) / rect.width) * minimapLayout.cw;
      const py = ((e.clientY - rect.top) / rect.height) * minimapLayout.ch;
      const wx = (px - minimapLayout.ox) / minimapLayout.scale;
      const wz = (py - minimapLayout.oy) / minimapLayout.scale;
      teleportPlayerTo(wx, wz);
    });

    if (!handle) return;
    let drag = null;
    const currentSize = () => {
      if (state.minimapSize != null) return state.minimapSize;
      const w = canvasEl.getBoundingClientRect().width;
      return Math.round(w) || 184;
    };
    handle.addEventListener('pointerdown', (e) => {
      if (!active) return;
      e.preventDefault();
      e.stopPropagation();
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, size: currentSize() };
      try {
        handle.setPointerCapture(e.pointerId);
      } catch (err) {
        /* ignore */
      }
      handle.classList.add('is-dragging');
    });
    handle.addEventListener('pointermove', (e) => {
      if (!drag || drag.id !== e.pointerId) return;
      e.preventDefault();
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      applyMinimapSize(drag.size + (dx - dy) * 0.62, false);
    });
    const endDrag = (e) => {
      if (!drag || drag.id !== e.pointerId) return;
      drag = null;
      handle.classList.remove('is-dragging');
      if (state.minimapSize != null) applyMinimapSize(state.minimapSize, true);
    };
    handle.addEventListener('pointerup', endDrag);
    handle.addEventListener('pointercancel', endDrag);
    // double click / double tap = reset to the responsive default size
    handle.addEventListener('dblclick', (e) => {
      e.preventDefault();
      applyMinimapSize(null, true);
    });
    // keyboard: ←/↓ smaller, →/↑ bigger, Home or 0 = default
    handle.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
        e.preventDefault();
        applyMinimapSize(currentSize() + 20, true);
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
        e.preventDefault();
        applyMinimapSize(currentSize() - 20, true);
      } else if (e.key === 'Home' || e.key === '0') {
        e.preventDefault();
        applyMinimapSize(null, true);
      }
    });
  }

  /* ------------------------------ UI: lists ------------------------------- */

  function catOf(poi) {
    return CITY_CATS[poi.cat] || CAT_FALLBACK;
  }

  function fmtDist(m) {
    if (m < 1000) return `${Math.round(m)}m`;
    return `${(m / 1000).toFixed(1)}km`;
  }

  /* ------------------------------ unified search --------------------------- */

  const SEARCH_COLORS = { address: '#ffd27a', road: '#7ee0ff', place: '#ffb3c7' };

  function compactText(s) {
    return String(s).toLowerCase().replace(/\s+/g, '');
  }

  function nearestOnPolyline(pts, px, pz) {
    let best = { x: pts[0][0], z: pts[0][1], d: Infinity };
    for (let i = 0; i < pts.length - 1; i++) {
      const ax = pts[i][0];
      const az = pts[i][1];
      const bx = pts[i + 1][0];
      const bz = pts[i + 1][1];
      const dx = bx - ax;
      const dz = bz - az;
      const l2 = dx * dx + dz * dz;
      let t = l2 === 0 ? 0 : ((px - ax) * dx + (pz - az) * dz) / l2;
      t = clamp(t, 0, 1);
      const qx = ax + dx * t;
      const qz = az + dz * t;
      const d = Math.hypot(px - qx, pz - qz);
      if (d < best.d) best = { x: qx, z: qz, d };
    }
    return best;
  }

  function shortAddressOf(road) {
    return String(road || '').replace(/^(경기도|경기)\s+/, '').replace(/^고양시\s+/, '');
  }

  /** '경기 고양시 일산동구 정발산로 24' -> '정발산로|24' ('' when no house number). */
  function roadKeyOf(road) {
    if (!road) return '';
    const toks = String(road).replace(/\([^)]*\)/g, ' ').trim().split(/\s+/).filter(Boolean);
    if (toks.length < 2) return '';
    const hn = toks[toks.length - 1];
    if (!/^\d+(?:-\d+)?$/.test(hn)) return '';
    const street = toks[toks.length - 2];
    if (/^\d+(?:-\d+)?$/.test(street)) return '';
    return compactText(street) + '|' + hn;
  }

  /** One flat, pre-normalised index over shops, addresses, named roads and landmarks. */
  function buildSearchDocs() {
    if (state.searchDocs) return state.searchDocs;
    const docs = [];
    for (const p of data.pois) {
      const cat = catOf(p);
      docs.push({
        type: 'shop',
        poi: p,
        name: p.name,
        sub: cat.label + (p.road ? ` · ${shortAddressOf(p.road)}` : ''),
        color: cat.color,
        x: p.anchor.x,
        y: p.anchor.y,
        z: p.anchor.z,
        k: roadKeyOf(p.road),
        text: compactText(`${p.name} ${cat.label} ${p.cat} ${p.sub || ''} ${p.road || ''} ${p.jibun || ''}`),
        nameText: compactText(p.name),
      });
    }
    for (const a of data.addresses || []) {
      const base = `${a.s} ${a.h}`;
      docs.push({
        type: 'address',
        addr: a,
        name: base,
        sub: '주소' + (a.n ? ` · ${a.n}` : '') + (a.g ? ` · ${a.g}` : a.d ? ` · ${a.d}` : ''),
        color: SEARCH_COLORS.address,
        x: a.x,
        y: 3.5,
        z: a.z,
        k: compactText(a.s) + '|' + a.h,
        text: compactText(`${base} ${a.n} ${a.d} ${a.g} 고양시 일산 경기도`),
        nameText: compactText(base),
      });
    }
    for (const r of data.roadsNamed || []) {
      docs.push({
        type: 'road',
        road: r,
        name: r.name,
        sub: '도로',
        color: SEARCH_COLORS.road,
        x: r.pts[0][0],
        y: 3.5,
        z: r.pts[0][1],
        text: compactText(`${r.name} 도로`),
        nameText: compactText(r.name),
      });
    }
    for (const l of data.landmarks || []) {
      docs.push({
        type: 'place',
        place: l,
        name: l.name,
        sub: '장소',
        color: SEARCH_COLORS.place,
        x: l.x,
        y: l.y,
        z: l.z,
        text: compactText(`${l.name} 장소 ${l.kind || ''}`),
        nameText: compactText(l.name),
      });
    }
    state.searchDocs = docs;
    return docs;
  }

  /**
   * Matches every whitespace-separated token across shops, addresses, road names
   * and landmarks. Address-looking queries ("정발산로 24", "일산동구 정발산로 24")
   * first match the exact road + house number key so that "240" or
   * "정발산로24번길" don't pollute the results. Results are ranked exact name →
   * prefix → substring, then type (address, road, shop, place) and distance.
   */
  function searchAll(query) {
    const raw = query.trim();
    if (!raw) return [];
    const rawToks = raw.replace(/\([^)]*\)/g, ' ').split(/\s+/).filter(Boolean);
    const tokens = rawToks.map(compactText).filter(Boolean);
    if (!tokens.length) return [];
    const numRegex = tokens.map((t) =>
      /^\d+(?:-\d+)?$/.test(t) ? new RegExp('(^|[^0-9-])' + t.replace(/-/g, '\\-') + '(?=[^0-9-]|$)') : null
    );
    const qc = compactText(raw);
    let addrKey = '';
    if (rawToks.length >= 2 && /^\d+(?:-\d+)?$/.test(rawToks[rawToks.length - 1])) {
      const street = rawToks[rawToks.length - 2];
      if (!/^\d+(?:-\d+)?$/.test(street)) addrKey = compactText(street) + '|' + rawToks[rawToks.length - 1];
    }
    const px = state.player.x;
    const pz = state.player.z;
    const docs = buildSearchDocs();
    let source = docs;
    if (addrKey) {
      const exact = [];
      for (let i = 0; i < docs.length; i++) if (docs[i].k === addrKey) exact.push(docs[i]);
      if (exact.length) source = exact;
    }
    const out = [];
    for (let i = 0; i < source.length; i++) {
      const doc = source[i];
      let ok = true;
      for (let k = 0; k < tokens.length; k++) {
        const hit = numRegex[k] ? numRegex[k].test(doc.text) : doc.text.includes(tokens[k]);
        if (!hit) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      let res = doc;
      let dist;
      if (doc.type === 'road') {
        const near = nearestOnPolyline(doc.road.pts, px, pz);
        res = Object.assign({}, doc, { x: near.x, z: near.z });
        dist = near.d;
      } else {
        dist = Math.hypot(doc.x - px, doc.z - pz);
      }
      let rank = 3;
      if (doc.nameText === qc) rank = 0;
      else if (doc.nameText.startsWith(qc)) rank = 1;
      else if (doc.nameText.includes(qc)) rank = 2;
      const typeRank = doc.type === 'address' ? 0 : doc.type === 'road' ? 1 : doc.type === 'shop' ? 2 : 3;
      out.push(Object.assign({}, res, { dist, rank, typeRank }));
    }
    out.sort(
      (a, b) => a.rank - b.rank || a.typeRank - b.typeRank || a.dist - b.dist || a.name.localeCompare(b.name, 'ko')
    );
    return out;
  }

  function makeResultRow(res, onPick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'search-hit';
    btn.setAttribute('role', 'option');
    btn.dataset.type = res.type;
    btn.style.setProperty('--c', res.color);
    const dot = document.createElement('i');
    dot.setAttribute('aria-hidden', 'true');
    const text = document.createElement('span');
    text.className = 'search-hit-text';
    const strong = document.createElement('strong');
    strong.textContent = res.name;
    const small = document.createElement('small');
    small.textContent = res.sub;
    text.append(strong, small);
    const dist = document.createElement('span');
    dist.className = 'search-hit-dist';
    dist.textContent = fmtDist(res.dist);
    btn.append(dot, text, dist);
    btn.title = `${res.name} · ${res.sub} · ${fmtDist(res.dist)}`;
    btn.addEventListener('click', () => onPick(res));
    return btn;
  }

  function chooseSearchResult(res) {
    closeSearchDropdown();
    if (state.panelOpen) closeShopsPanel();
    if (dom.searchInput) dom.searchInput.blur();
    if (dom.shopSearchInput) dom.shopSearchInput.blur();
    if (res.type === 'shop' && res.poi) setWaypoint(res.poi);
    else setCustomTarget(res);
    setShopQuery('');
    showToast(`목적지: ${res.name}`);
  }

  function renderPanelSearch(q) {
    const all = searchAll(q);
    dom.shopFilters.hidden = true;
    dom.shopsList.hidden = true;
    if (dom.shopsMoreBtn) dom.shopsMoreBtn.hidden = true;
    dom.shopsSearchResults.hidden = false;
    dom.shopsSearchResults.textContent = '';
    dom.shopsStatus.hidden = false;
    const MAXR = 80;
    dom.shopsStatus.textContent =
      all.length > MAXR ? `‘${q}’ 검색 결과 ${all.length}곳 중 상위 ${MAXR}곳` : `‘${q}’ 검색 결과 ${all.length}곳`;
    const frag = document.createDocumentFragment();
    for (let i = 0; i < Math.min(all.length, MAXR); i++) frag.appendChild(makeResultRow(all[i], chooseSearchResult));
    dom.shopsSearchResults.appendChild(frag);
    dom.shopsSearchResults.scrollTop = 0;
    dom.shopsEmpty.hidden = all.length !== 0;
  }

  function ensureSortedShopPois() {
    if (state.sortedShopPois) return state.sortedShopPois;
    state.sortedShopPois = [...data.pois].sort((a, b) => {
      const ca = CAT_ORDER.indexOf(a.cat);
      const cb = CAT_ORDER.indexOf(b.cat);
      if (ca !== cb) return ca - cb;
      return a.name.localeCompare(b.name, 'ko');
    });
    return state.sortedShopPois;
  }

  function createShopRow(p, frag) {
    const cat = catOf(p);
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'shop-row';
    row.dataset.id = p.id;
    row.dataset.cat = p.cat;
    row.style.setProperty('--c', cat.color);
    const dot = document.createElement('i');
    dot.setAttribute('aria-hidden', 'true');
    const text = document.createElement('span');
    text.className = 'shop-row-text';
    const strong = document.createElement('strong');
    strong.textContent = p.name;
    const small = document.createElement('small');
    small.textContent = cat.label;
    text.append(strong, small);
    const dist = document.createElement('span');
    dist.className = 'shop-row-dist';
    dist.textContent = fmtDist(Math.hypot(p.ax - state.player.x, p.az - state.player.z));
    const arrow = document.createElement('span');
    arrow.className = 'shop-row-go';
    arrow.setAttribute('aria-hidden', 'true');
    arrow.textContent = '→';
    row.append(dot, text, dist, arrow);
    row.classList.toggle('is-target', state.targetPoi === p);
    row.addEventListener('click', () => {
      closeSearchDropdown();
      setWaypoint(p);
      closeShopsPanel();
      setShopQuery('');
    });
    state.renderedRows.push({ poi: p, row, distEl: dist });
    frag.appendChild(row);
  }

  /** Renders the category shop list in pages (120 rows at a time) so 10k+ places stay fast. */
  function renderShopList(reset) {
    if (reset) {
      state.shopListLimit = SHOP_LIST_PAGE;
      dom.shopsList.scrollTop = 0;
    }
    state.renderedRows = [];
    dom.shopsList.textContent = '';
    const sorted = ensureSortedShopPois();
    const filter = state.shopFilter;
    const frag = document.createDocumentFragment();
    let count = 0;
    let shown = 0;
    for (let i = 0; i < sorted.length; i++) {
      const p = sorted[i];
      if (filter !== 'all' && p.cat !== filter) continue;
      count++;
      if (shown < state.shopListLimit) {
        createShopRow(p, frag);
        shown++;
      }
    }
    dom.shopsList.appendChild(frag);
    if (filter === 'all') {
      dom.shopsStatus.hidden = true;
      dom.shopsStatus.textContent = '';
    } else {
      dom.shopsStatus.hidden = false;
      dom.shopsStatus.textContent = `${(CITY_CATS[filter] || CAT_FALLBACK).label} ${count.toLocaleString('ko-KR')}곳`;
    }
    dom.shopsEmpty.hidden = count !== 0;
    const remaining = count - shown;
    dom.shopsMoreBtn.hidden = remaining <= 0;
    if (remaining > 0) dom.shopsMoreBtn.textContent = `더 보기 (${remaining.toLocaleString('ko-KR')}곳 남음)`;
  }

  function refreshPanelSearchMode() {
    const q = state.searchQuery.trim();
    if (q) {
      dom.shopFilters.hidden = true;
      dom.shopsList.hidden = true;
      dom.shopsMoreBtn.hidden = true;
      renderPanelSearch(q);
    } else {
      dom.shopsSearchResults.hidden = true;
      dom.shopsSearchResults.textContent = '';
      dom.shopFilters.hidden = false;
      dom.shopsList.hidden = false;
      dom.shopsEmpty.hidden = true;
      renderShopList(true);
    }
  }

  function setShopQuery(value) {
    state.searchQuery = value;
    if (dom.searchInput && dom.searchInput.value !== value) dom.searchInput.value = value;
    if (dom.shopSearchInput && dom.shopSearchInput.value !== value) dom.shopSearchInput.value = value;
    if (dom.searchClear) dom.searchClear.hidden = !value;
    if (dom.shopSearchClear) dom.shopSearchClear.hidden = !value;
    if (state.searchOpen) renderTopResults();
    if (state.panelOpen || !value.trim()) refreshPanelSearchMode();
  }
  function highlightSearchHit() {
    if (!dom.searchResults) return;
    const rows = dom.searchResults.querySelectorAll('.search-hit');
    for (let i = 0; i < rows.length; i++) rows[i].classList.toggle('is-active', i === state.searchActive);
  }

  function renderTopResults() {
    const dd = dom.searchResults;
    if (!dd) return;
    if (!state.searchOpen) {
      dd.hidden = true;
      dom.searchInput.setAttribute('aria-expanded', 'false');
      return;
    }
    const q = state.searchQuery.trim();
    dd.textContent = '';
    state.searchHits = [];
    state.searchActive = -1;
    if (!q) {
      const p = document.createElement('div');
      p.className = 'search-empty';
      p.textContent = '가게·주소·도로·장소를 검색하세요 (예: 스타벅스, 중앙로 1283)';
      dd.appendChild(p);
    } else {
      const all = searchAll(q);
      state.searchHits = all.slice(0, 8);
      if (!all.length) {
        const p = document.createElement('div');
        p.className = 'search-empty';
        p.textContent = `‘${q}’에 대한 검색 결과가 없어요`;
        dd.appendChild(p);
      } else {
        state.searchActive = 0;
        const frag = document.createDocumentFragment();
        for (const res of state.searchHits) frag.appendChild(makeResultRow(res, chooseSearchResult));
        dd.appendChild(frag);
        if (all.length > state.searchHits.length) {
          const more = document.createElement('button');
          more.type = 'button';
          more.className = 'search-more';
          more.textContent = `전체 ${all.length}곳 보기`;
          more.addEventListener('click', () => {
            closeSearchDropdown();
            openShopsPanel();
          });
          dd.appendChild(more);
        }
      }
    }
    dd.hidden = false;
    dom.searchInput.setAttribute('aria-expanded', 'true');
    highlightSearchHit();
  }

  function openSearchDropdown() {
    state.searchOpen = true;
    renderTopResults();
  }

  function closeSearchDropdown() {
    state.searchActive = -1;
    if (!state.searchOpen) {
      if (dom.searchResults) dom.searchResults.hidden = true;
      return;
    }
    state.searchOpen = false;
    renderTopResults();
  }

  function bindSearchUI() {
    const top = dom.searchInput;
    const panel = dom.shopSearchInput;
    if (top) {
      top.addEventListener('focus', () => {
        keys.clear();
        clearPressedTouch();
        state.searchOpen = true;
        renderTopResults();
      });
      top.addEventListener('input', () => {
        state.searchOpen = true;
        setShopQuery(top.value);
      });
      top.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          if (!state.searchOpen) openSearchDropdown();
          const n = state.searchHits.length;
          if (!n) return;
          e.preventDefault();
          state.searchActive = (state.searchActive + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
          highlightSearchHit();
        } else if (e.key === 'Enter') {
          if (!state.searchHits.length) return;
          e.preventDefault();
          const res = state.searchHits[clamp(state.searchActive, 0, state.searchHits.length - 1)];
          if (res) chooseSearchResult(res);
        }
      });
    }
    if (dom.searchClear) {
      dom.searchClear.addEventListener('click', () => {
        state.searchOpen = true;
        setShopQuery('');
        if (top) top.focus();
      });
    }
    if (panel) {
      panel.addEventListener('focus', () => {
        keys.clear();
        clearPressedTouch();
      });
      panel.addEventListener('input', () => {
        if (state.searchOpen) closeSearchDropdown();
        setShopQuery(panel.value);
      });
      panel.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          const q = state.searchQuery.trim();
          if (!q) return;
          const all = searchAll(q);
          if (all.length) {
            e.preventDefault();
            chooseSearchResult(all[0]);
          }
        } else if (e.key === 'Escape' && panel.value) {
          e.preventDefault();
          e.stopPropagation();
          setShopQuery('');
        }
      });
    }
    if (dom.shopSearchClear) {
      dom.shopSearchClear.addEventListener('click', () => {
        setShopQuery('');
        if (panel) panel.focus();
      });
    }
    document.addEventListener('pointerdown', (e) => {
      if (state.searchOpen && dom.searchWrap && !dom.searchWrap.contains(e.target)) closeSearchDropdown();
    });
  }

  function setupCityUI() {
    dom.title.textContent = data.meta.title || '일산 도심 산책';
    dom.subtitle.textContent = data.meta.subtitle || '';
    dom.shopBadge.textContent = data.pois.length.toLocaleString('ko-KR');
    dom.shopsTotal.textContent = `${data.pois.length.toLocaleString('ko-KR')}곳`;

    // ---- category filter chips ----
    const counts = {};
    for (const p of data.pois) counts[p.cat] = (counts[p.cat] || 0) + 1;

    const makeChip = (key, label, count) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'filter-chip' + (key === 'all' ? ' is-active' : '');
      btn.dataset.filter = key;
      btn.setAttribute('aria-pressed', key === 'all' ? 'true' : 'false');
      if (key !== 'all') btn.style.setProperty('--c', (CITY_CATS[key] || CAT_FALLBACK).color);
      const dot = document.createElement('i');
      dot.setAttribute('aria-hidden', 'true');
      const span = document.createElement('span');
      span.textContent = label;
      const b = document.createElement('b');
      b.textContent = count.toLocaleString('ko-KR');
      btn.append(dot, span, b);
      btn.addEventListener('click', () => applyShopFilter(key));
      return btn;
    };

    dom.shopFilters.appendChild(makeChip('all', '전체', data.pois.length));
    for (const cat of CAT_ORDER) {
      if (!counts[cat]) continue;
      dom.shopFilters.appendChild(makeChip(cat, (CITY_CATS[cat] || CAT_FALLBACK).label, counts[cat]));
    }

    dom.openShopsBtn.addEventListener('click', openShopsPanel);
    dom.shopsCloseBtn.addEventListener('click', closeShopsPanel);
    dom.shopsMoreBtn.addEventListener('click', () => {
      state.shopListLimit += SHOP_LIST_PAGE;
      renderShopList(false);
    });
    dom.wpCancel.addEventListener('click', clearWaypoint);
    if (dom.wpGoBtn) {
      // "바로이동" on the right side of the destination bar: teleport to the
      // destination and count it as arrived.
      dom.wpGoBtn.addEventListener('click', () => {
        const t = activeTarget();
        if (!t) return;
        const name = t.name;
        dom.wpGoBtn.blur();
        teleportPlayerTo(t.x, t.z);
        if (state.targetPoi || state.customTarget) {
          clearWaypoint();
          showToast(`도착! ${name}`);
        }
      });
    }
    dom.exitBtn.addEventListener('click', () => {
      if (typeof onExit === 'function') onExit();
    });
  }

  function applyShopFilter(key) {
    state.shopFilter = key;
    for (const btn of dom.shopFilters.querySelectorAll('.filter-chip')) {
      const on = btn.dataset.filter === key;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    renderShopList(true);
  }

  function updateShopDistances() {
    const p = state.player;
    for (let i = 0; i < state.renderedRows.length; i++) {
      const r = state.renderedRows[i];
      const d = Math.hypot(r.poi.ax - p.x, r.poi.az - p.z);
      r.distEl.textContent = fmtDist(d);
      r.row.classList.toggle('is-target', state.targetPoi === r.poi);
    }
  }

  function openShopsPanel() {
    state.panelOpen = true;
    keys.clear();
    clearPressedTouch();
    closeSearchDropdown();
    if (dom.shopSearchInput) dom.shopSearchInput.value = state.searchQuery;
    refreshPanelSearchMode();
    updateShopDistances();
    dom.shopsPanel.classList.add('is-open');
    dom.shopsPanel.setAttribute('aria-hidden', 'false');
    dom.openShopsBtn.setAttribute('aria-expanded', 'true');
    // On desktop, put the cursor straight into the search box; on touch devices
    // focusing an input would pop the keyboard open unexpectedly.
    if (dom.shopSearchInput && window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
      dom.shopSearchInput.focus({ preventScroll: true });
    } else {
      dom.shopsCloseBtn.focus({ preventScroll: true });
    }
  }

  function closeShopsPanel() {
    if (!state.panelOpen) return;
    state.panelOpen = false;
    if (dom.shopSearchInput && document.activeElement === dom.shopSearchInput) dom.shopSearchInput.blur();
    dom.shopsPanel.classList.remove('is-open');
    dom.shopsPanel.setAttribute('aria-hidden', 'true');
    dom.openShopsBtn.setAttribute('aria-expanded', 'false');
  }

  function applyBeaconColor(color) {
    if (!beacon || !beaconMats) return;
    beacon.visible = true;
    beaconMats.beamMat.color.set(color);
    beaconMats.ringMat.color.set(color);
    beaconMats.gemMat.color.set(color);
  }

  /** Destination set from a shop POI (the label pool highlights its floating chip). */
  function setWaypoint(poi) {
    state.customTarget = null;
    state.targetPoi = poi;
    const cat = catOf(poi);
    applyBeaconColor(cat.color);
    if (beacon) beacon.position.set(poi.anchor.x, 0, poi.anchor.z);
    dom.wpDot.style.setProperty('--c', cat.color);
    dom.wpName.textContent = poi.name;
    dom.waypointBar.hidden = false;
    updateShopDistances();
    updateWaypointBar();
    updateNearby(true);
  }

  /** Nearest walkable spot around (x, z): nudges address/landmark targets from
   *  inside a building footprint out to the street in front of it. */
  function freeSpotNear(x, z, maxR = 26) {
    if (!collidesAt(x, z, 0.6)) return { x, z };
    const px = state.player.x;
    const pz = state.player.z;
    let best = null;
    let bestScore = Infinity;
    for (let r = 1.5; r <= maxR; r += 1.5) {
      for (let k = 0; k < 12; k++) {
        const a = (k / 12) * tau + r * 0.37;
        const nx = x + Math.cos(a) * r;
        const nz = z + Math.sin(a) * r;
        if (!inBounds(nx, nz, 6) || collidesAt(nx, nz, 0.6)) continue;
        // Prefer a spot close to the address that is also on the player's side
        // of the building, so the beacon is usually already in view.
        const score = r + 0.1 * Math.hypot(nx - px, nz - pz);
        if (score < bestScore) {
          bestScore = score;
          best = { x: nx, z: nz };
        }
      }
    }
    return best || { x, z };
  }

  /** Destination set from an address, road, or landmark search result. */
  function setCustomTarget(res) {
    state.targetPoi = null;
    const color = res.color || SEARCH_COLORS.address;
    const y = res.y ?? 3.5;
    const spot = res.type === 'road' ? { x: res.x, z: res.z } : freeSpotNear(res.x, res.z);
    state.customTarget = { name: res.name, x: spot.x, y, z: spot.z, color };
    applyBeaconColor(color);
    if (beacon) beacon.position.set(spot.x, 0, spot.z);
    dom.wpDot.style.setProperty('--c', color);
    dom.wpName.textContent = res.name;
    dom.waypointBar.hidden = false;
    updateShopDistances();
    updateWaypointBar();
    updateNearby(true);
  }

  function clearWaypoint() {
    state.targetPoi = null;
    state.customTarget = null;
    if (beacon) beacon.visible = false;
    dom.waypointBar.hidden = true;
    updateShopDistances();
    updateNearby(true);
  }

  function activeTarget() {
    if (state.targetPoi) {
      return { name: state.targetPoi.name, x: state.targetPoi.anchor.x, z: state.targetPoi.anchor.z };
    }
    if (state.customTarget) return state.customTarget;
    return null;
  }

  function updateWaypointBar() {
    const t = activeTarget();
    if (!t) return;
    const p = state.player;
    const d = Math.hypot(t.x - p.x, t.z - p.z);
    dom.wpDist.textContent = fmtDist(d);
    if (d < 3.4) {
      const name = t.name;
      clearWaypoint();
      showToast(`도착! ${name}`);
    }
  }

  function updateNearby(force) {
    const p = state.player;
    const arr = [];
    for (const poi of data.pois) {
      const d = Math.hypot(poi.anchor.x - p.x, poi.anchor.z - p.z);
      poi._d = d;
      arr.push(poi);
    }
    arr.sort((a, b) => a._d - b._d);
    const near = arr.slice(0, 6);
    const sig = near.map((x) => x.id).join(',');
    if (force || sig !== state.nearSig) {
      state.nearSig = sig;
      dom.nearbyList.textContent = '';
      for (const poi of near) {
        const cat = catOf(poi);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'nearby-row';
        btn.style.setProperty('--c', cat.color);
        const dot = document.createElement('i');
        dot.setAttribute('aria-hidden', 'true');
        const name = document.createElement('span');
        name.className = 'nearby-name';
        name.textContent = poi.name;
        const dist = document.createElement('span');
        dist.className = 'nearby-dist';
        dist.textContent = fmtDist(poi._d);
        btn.append(dot, name, dist);
        btn.title = `${poi.name} · ${cat.label} · ${fmtDist(poi._d)}`;
        btn.addEventListener('click', () => setWaypoint(poi));
        dom.nearbyList.appendChild(btn);
      }
    } else {
      const rows = dom.nearbyList.children;
      for (let i = 0; i < rows.length && i < near.length; i++) {
        const poi = near[i];
        const dEl = rows[i].querySelector('.nearby-dist');
        if (dEl) dEl.textContent = fmtDist(poi._d);
        rows[i].classList.toggle('is-target', state.targetPoi === poi);
      }
    }
  }

  function showToast(text) {
    dom.toast.textContent = text;
    dom.toast.classList.add('is-visible');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => dom.toast.classList.remove('is-visible'), 2600);
  }

  /* ------------------------------ input ----------------------------------- */

  function bindCityEvents() {
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', () => keys.clear());

    // Right (or middle) mouse button held + drag = pan the view; left drag = orbit.
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('pointerdown', (e) => {
      if (!active) return;
      if (e.button !== 0 && e.button !== 1 && e.button !== 2) return;
      e.preventDefault();
      const pan = e.button === 2 || e.button === 1;
      dragState = { id: e.pointerId, x: e.clientX, y: e.clientY, mode: pan ? 'pan' : 'rotate' };
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch (err) {
        /* ignore */
      }
      canvas.style.cursor = pan ? 'move' : 'grabbing';
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!dragState || dragState.id !== e.pointerId) return;
      const dx = e.clientX - dragState.x;
      const dy = e.clientY - dragState.y;
      dragState.x = e.clientX;
      dragState.y = e.clientY;
      if (dragState.mode === 'pan') {
        const sinY = Math.sin(state.camYaw);
        const cosY = Math.cos(state.camYaw);
        const rightX = cosY;
        const rightZ = -sinY;
        const fwdX = -sinY;
        const fwdZ = -cosY;
        const s = state.camDist * 0.0017;
        // content follows the cursor: drag right → view moves left, drag down → view moves back
        state.camPan.x += (-rightX * dx + fwdX * dy) * s;
        state.camPan.z += (-rightZ * dx + fwdZ * dy) * s;
        const len = Math.hypot(state.camPan.x, state.camPan.z);
        if (len > CAM_PAN_LIMIT) {
          state.camPan.x *= CAM_PAN_LIMIT / len;
          state.camPan.z *= CAM_PAN_LIMIT / len;
        }
      } else {
        state.camYaw -= dx * 0.0048;
        state.camPitch = clamp(state.camPitch + dy * 0.0034, CAM_MIN_PITCH, CAM_MAX_PITCH);
      }
    });
    const endDrag = (e) => {
      if (dragState && dragState.id === e.pointerId) {
        dragState = null;
        canvas.style.cursor = 'grab';
      }
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    canvas.addEventListener('wheel', (e) => {
      if (!active) return;
      e.preventDefault();
      state.camDist = clamp(state.camDist * Math.exp(e.deltaY * 0.0011), CAM_MIN_DIST, CAM_MAX_DIST);
    }, { passive: false });

    window.addEventListener('resize', onWindowResize);
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(() => {
        if (active) resizeCity();
      }).observe(dom.host);
    }
  }

  function onKeyDown(e) {
    if (!active) return;
    const t = e.target;
    // Typing in the search boxes must never move the character.
    if (t && t.closest && t.closest('input, textarea, select')) {
      if (e.code === 'Escape') {
        e.preventDefault();
        if (state.searchOpen) closeSearchDropdown();
        else if (state.panelOpen) {
          if (state.searchQuery) setShopQuery('');
          else closeShopsPanel();
        } else if (t === dom.searchInput) {
          t.blur();
        } else if (state.targetPoi || state.customTarget) {
          clearWaypoint();
        }
      }
      return;
    }
    const onControl = t && t.closest && t.closest('button, a');
    if (onControl && (e.code === 'Space' || e.code === 'Enter')) return;
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
    if (e.code === 'Escape') {
      if (state.searchOpen) closeSearchDropdown();
      else if (state.panelOpen) closeShopsPanel();
      else if (state.targetPoi || state.customTarget) clearWaypoint();
      return;
    }
    if (state.panelOpen) return;
    keys.add(e.code);
    if (e.code === 'Space' && !e.repeat) jumpQueued = true;
    if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') keys.add('Shift');
  }

  function onKeyUp(e) {
    keys.delete(e.code);
    if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
      if (!keys.has('ShiftLeft') && !keys.has('ShiftRight')) keys.delete('Shift');
    }
  }

  /* ------------------------------ city update ----------------------------- */

  function onWindowResize() {
    if (active) resizeCity();
  }

  function resizeCity() {
    if (!renderer) return;
    const rect = dom.host.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    state.viewW = w;
    state.viewH = h;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    // Portrait screens get a wider vertical FOV so the street stays readable.
    const wantFov = camera.aspect < 0.8 ? 70 : 58;
    if (Math.abs(camera.fov - wantFov) > 0.01) camera.fov = wantFov;
    camera.updateProjectionMatrix();
    // keep a user-resized minimap inside the new viewport bounds
    if (state.minimapSize != null) applyMinimapSize(state.minimapSize, false);
  }

  function updatePlayer(dt) {
    const p = state.player;
    let fwd = 0;
    let strafe = 0;
    if (!state.panelOpen) {
      fwd = (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0);
      strafe = (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
    }
    const running = keys.has('ShiftLeft') || keys.has('ShiftRight') || keys.has('Shift');
    const sinY = Math.sin(state.camYaw);
    const cosY = Math.cos(state.camYaw);
    let mx = -sinY * fwd + cosY * strafe;
    let mz = -cosY * fwd - sinY * strafe;
    const ml = Math.hypot(mx, mz);
    if (ml > 0.001) {
      mx /= ml;
      mz /= ml;
      // Walking recentres the camera on the character after a pan.
      const rk = 1 - Math.exp(-dt * 3.6);
      state.camPan.x -= state.camPan.x * rk;
      state.camPan.z -= state.camPan.z * rk;
    }
    const maxSpeed = running ? RUN_SPEED : WALK_SPEED;
    const ak = 1 - Math.exp(-dt * (ml > 0.001 ? 13 : 17));
    p.vx += (mx * maxSpeed - p.vx) * ak;
    p.vz += (mz * maxSpeed - p.vz) * ak;

    if (jumpQueued) {
      if (p.grounded) {
        p.vy = JUMP_SPEED;
        p.grounded = false;
      }
      jumpQueued = false;
    }
    if (!p.grounded) {
      p.vy -= GRAVITY * dt;
      p.y += p.vy * dt;
      if (p.y <= 0) {
        p.y = 0;
        p.vy = 0;
        p.grounded = true;
      }
    }

    const R = PLAYER_RADIUS;
    const nx = p.x + p.vx * dt;
    if (!collidesAt(nx, p.z, R)) p.x = nx;
    else p.vx = 0;
    const nz = p.z + p.vz * dt;
    if (!collidesAt(p.x, nz, R)) p.z = nz;
    else p.vz = 0;

    const pad = 8;
    p.x = clamp(p.x, state.bounds.minX + pad, state.bounds.maxX - pad);
    p.z = clamp(p.z, state.bounds.minZ + pad, state.bounds.maxZ - pad);

    const spd = Math.hypot(p.vx, p.vz);
    p.speed = spd;
    if (spd > 0.4) {
      p.yaw = dampAngle(p.yaw, Math.atan2(p.vx, p.vz), 13, dt);
    }
    if (spd > 0.25 && p.grounded) {
      p.phase += dt * (4.6 + spd * 1.35);
    }
    p.moveBlend += ((spd > 0.25 ? Math.min(1, spd / WALK_SPEED) : 0) - p.moveBlend) * (1 - Math.exp(-dt * 11));
    p.runBlend += ((running && spd > 4.2 ? 1 : 0) - p.runBlend) * (1 - Math.exp(-dt * 8));
  }

  function updateCharacter(now) {
    const p = state.player;
    const parts = state.parts;
    if (!parts) return;
    parts.root.position.set(p.x, LAYER.feet + p.y, p.z);
    parts.root.rotation.y = p.yaw;

    const moving = p.moveBlend;
    const amp = (0.52 + 0.3 * p.runBlend) * moving;
    const s = Math.sin(p.phase);
    const c = Math.cos(p.phase);
    let legL = s * amp;
    let legR = -s * amp;
    let armL = -s * amp * 0.85;
    let armR = s * amp * 0.85;

    if (!p.grounded) {
      legL = 0.5;
      legR = -0.32;
      armL = -0.6;
      armR = 0.4;
    }

    parts.legL.rotation.x = legL;
    parts.legR.rotation.x = legR;
    parts.armL.rotation.x = armL;
    parts.armR.rotation.x = armR;
    parts.upper.rotation.x = 0.03 + 0.1 * moving * (0.55 + 0.7 * p.runBlend);
    parts.head.rotation.x = -0.03 - 0.06 * moving * (0.55 + 0.7 * p.runBlend);
    parts.body.position.y = p.grounded
      ? Math.abs(c) * 0.05 * amp + Math.sin(now * 0.0017) * 0.012 * (1 - moving)
      : 0.03;
  }

  function updateCamera(dt) {
    const p = state.player;
    _target.set(p.x + state.camPan.x, 1.52 + p.y * 0.55, p.z + state.camPan.z);
    state.camTarget.lerp(_target, 1 - Math.exp(-dt * 12));

    const cp = Math.cos(state.camPitch);
    const sp = Math.sin(state.camPitch);
    const ox = Math.sin(state.camYaw) * cp;
    const oy = sp;
    const oz = Math.cos(state.camYaw) * cp;

    let dist = state.camDist;
    for (let f = 1; f >= 0.2; f -= 0.08) {
      const cx = state.camTarget.x + ox * state.camDist * f;
      const cy = state.camTarget.y + oy * state.camDist * f;
      const cz = state.camTarget.z + oz * state.camDist * f;
      if (cy > 0.75 && !buildingBlocking(cx, cz, cy - 0.25)) {
        dist = state.camDist * f;
        break;
      }
      dist = state.camDist * 0.2;
    }

    const wx = state.camTarget.x + ox * dist;
    const wy = Math.max(0.75, state.camTarget.y + oy * dist);
    const wz = state.camTarget.z + oz * dist;
    const k = 1 - Math.exp(-dt * 15);
    camera.position.x += (wx - camera.position.x) * k;
    camera.position.y += (wy - camera.position.y) * k;
    camera.position.z += (wz - camera.position.z) * k;
    camera.lookAt(state.camTarget);

    // keep the shadow frustum around the player
    sun.position.set(p.x + SUN_OFFSET.x, SUN_OFFSET.y, p.z + SUN_OFFSET.z);
    sun.target.position.set(p.x, 0, p.z);
    sun.target.updateMatrixWorld();
  }

  const _target = new THREE.Vector3();
  const _v = new THREE.Vector3();

  function isOccluded(ax, ay, az) {
    const cam = camera.position;
    const steps = 9;
    for (let i = 1; i <= steps; i++) {
      const t = 0.1 + (i / steps) * 0.82;
      const x = cam.x + (ax - cam.x) * t;
      const y = cam.y + (ay - cam.y) * t;
      const z = cam.z + (az - cam.z) * t;
      if (y < 0.2) continue;
      if (buildingBlocking(x, z, y)) return true;
    }
    return false;
  }

  function labelKindOfMajor(kind) {
    return !['commercial', 'yes', 'office'].includes(kind);
  }

  /**
   * Renders floating name chips through a fixed pool of DOM elements. Only the
   * closest POIs (spatial grid), nearby major landmarks, the current target and
   * any destination label are considered each frame, so it scales to 10k+ shops.
   */
  function updateLabelsCity() {
    const W = state.viewW;
    const H = state.viewH;
    const p = state.player;
    const cands = [];
    const tgtPoi = state.targetPoi;
    const tgtCustom = state.customTarget;

    let tgtPoiAdded = false;
    const near = nearbyPois(p.x, p.z, LABEL_POI_RANGE);
    for (let i = 0; i < near.length; i++) {
      const poi = near[i].p;
      const isTarget = poi === tgtPoi;
      if (isTarget) tgtPoiAdded = true;
      const dist = Math.sqrt(near[i].d2);
      cands.push({
        kind: 'poi', x: poi.ax, y: poi.anchor.y, z: poi.az, isTarget,
        pri: isTarget ? 1e9 : 600 - dist, text: poi.name, color: catOf(poi).color, dist,
      });
    }
    if (tgtPoi && !tgtPoiAdded) {
      cands.push({
        kind: 'poi', x: tgtPoi.ax, y: tgtPoi.anchor.y, z: tgtPoi.az, isTarget: true,
        pri: 1e9, text: tgtPoi.name, color: catOf(tgtPoi).color, dist: 0,
      });
    }
    if (tgtCustom) {
      cands.push({
        kind: 'custom', x: tgtCustom.x, y: tgtCustom.y + 1.3, z: tgtCustom.z, isTarget: true,
        pri: 1e9 + 1, text: tgtCustom.name, color: tgtCustom.color, dist: 0,
      });
    }

    const lms = data.landmarks || [];
    for (let i = 0; i < lms.length; i++) {
      const l = lms[i];
      const dx = l.x - p.x;
      const dz = l.z - p.z;
      const d2 = dx * dx + dz * dz;
      const major = labelKindOfMajor(l.kind);
      const r = major ? 155 : 74;
      if (d2 > r * r) continue;
      const dist = Math.sqrt(d2);
      cands.push({
        kind: major ? 'major' : 'building', x: l.x, y: l.y, z: l.z, isTarget: false,
        pri: major ? 530 - dist * 0.55 : 95 - dist * 0.4, text: l.name, dist,
      });
    }

    cands.sort((a, b) => b.pri - a.pri);
    _placed.length = 0;
    _blocked.length = 0;

    // HUD panels and controls reserve screen space; labels never draw under them.
    for (const el of [dom.topBar, dom.minimapPanel, dom.nearbyPanel, dom.hintBar, dom.touchPad, dom.touchActions, dom.waypointBar]) {
      if (!el) continue;
      if (el === dom.waypointBar && el.hidden) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      _blocked.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
    }

    let used = 0;
    let checked = 0;
    for (let i = 0; i < cands.length && used < LABEL_POOL; i++) {
      const c = cands[i];
      if (!c.isTarget) {
        if (++checked > 92) break;
      }
      _v.set(c.x, c.y, c.z).project(camera);
      if (_v.z > 1 || _v.z < -1) continue;
      const sx = (_v.x * 0.5 + 0.5) * W;
      const sy = (-_v.y * 0.5 + 0.5) * H;
      if (sx < -140 || sx > W + 140 || sy < -50 || sy > H + 70) continue;
      if (!c.isTarget && isOccluded(c.x, c.y, c.z)) continue;

      const kind = c.kind === 'poi' ? (c.isTarget ? 'target' : 'poi') : c.kind === 'custom' ? 'custom' : c.kind;
      const w = measureLabelWidth(c.text, kind);
      const h = kind === 'building' ? 22 : 25;
      const left = sx - w / 2;
      const right = sx + w / 2;
      const bottom = sy - 4;
      const top = bottom - h;
      let ok = left >= 4 && right <= W - 4 && top >= 4 && bottom <= H - 6;
      if (ok) {
        for (let k = 0; k < _blocked.length; k++) {
          const r = _blocked[k];
          if (left < r.right + 6 && right > r.left - 6 && top < r.bottom + 6 && bottom > r.top - 6) {
            ok = false;
            break;
          }
        }
      }
      if (ok) {
        for (let k = 0; k < _placed.length; k++) {
          const r = _placed[k];
          if (left < r.right + 4 && right > r.left - 4 && top < r.bottom + 3 && bottom > r.top - 3) {
            ok = false;
            break;
          }
        }
      }
      if (!ok) continue;
      _placed.push({ left, top, right, bottom });
      const slot = state.labelSlots[used];
      const sig = kind + '|' + (c.color || '') + '|' + (c.text || '');
      if (slot.sig !== sig) {
        slot.sig = sig;
        slot.el.className =
          'shop-label' +
          (kind === 'major' ? ' is-landmark is-major' : kind === 'building' ? ' is-landmark is-building' :
            kind === 'custom' ? ' is-target is-custom' : kind === 'target' ? ' is-target' : '');
        if (c.color) slot.el.style.setProperty('--c', c.color);
        slot.span.textContent = c.text;
      }
      slot.el.style.transform = `translate3d(${sx.toFixed(1)}px, ${bottom.toFixed(1)}px, 0) translate(-50%, -100%)`;
      slot.el.classList.add('is-visible');
      used++;
    }
    for (let i = used; i < state.labelSlots.length; i++) {
      if (state.labelSlots[i].el.classList.contains('is-visible')) state.labelSlots[i].el.classList.remove('is-visible');
    }
  }

  const _placed = [];
  const _blocked = [];

  function updateHud(dt, now) {
    state.uiTimer -= dt;
    if (state.uiTimer <= 0) {
      state.uiTimer = 0.22;
      updateWaypointBar();
      updateNearby(false);
      if (state.panelOpen) {
        state.shopTimer -= 0.22;
        if (state.shopTimer <= 0) {
          state.shopTimer = 0.6;
          updateShopDistances();
        }
      }
    }
    drawMinimap(now);
  }

  function tickCity(now) {
    requestAnimationFrame(tickCity);
    if (!active || !inited) return;
    const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000 || 0.016));
    lastTime = now;

    updatePlayer(dt);
    updateNpcs(dt);
    updateCyclists(dt);
    updateCharacter(now);
    updateCamera(dt);
    updateSigns();

    if (beacon && beacon.visible && beaconMats) {
      const pulse = 0.5 + 0.5 * Math.sin(now * 0.004);
      beaconMats.beamMat.opacity = 0.2 + 0.12 * pulse;
      beaconMats.ring.scale.setScalar(1 + pulse * 0.35);
      beaconMats.gem.position.y = 6 + Math.sin(now * 0.003) * 0.4;
      beaconMats.gem.rotation.y = now * 0.0016;
    }

    updateLabelsCity();
    updateHud(dt, now);
    renderer.render(scene, camera);
  }

  /* ------------------------------ init / enter / exit --------------------- */

  function clearPressedTouch() {
    if (!dom.root) return;
    dom.root.querySelectorAll('.touch-btn.is-pressed').forEach((b) => b.classList.remove('is-pressed'));
  }

  function resetInput() {
    keys.clear();
    jumpQueued = false;
    dragState = null;
    clearPressedTouch();
    closeSearchDropdown();
  }

  function bindTouchControls() {
    if (!dom.root) return;
    dom.root.querySelectorAll('.touch-btn').forEach((btn) => {
      const key = btn.dataset.key;
      const action = btn.dataset.action;
      const press = (e) => {
        if (!active) return;
        e.preventDefault();
        btn.classList.add('is-pressed');
        try {
          btn.setPointerCapture(e.pointerId);
        } catch (err) {
          /* ignore */
        }
        if (action === 'jump') {
          jumpQueued = true;
        } else if (key) {
          keys.add(key);
        }
      };
      const release = () => {
        btn.classList.remove('is-pressed');
        if (key) keys.delete(key);
      };
      btn.addEventListener('pointerdown', press);
      btn.addEventListener('pointerup', release);
      btn.addEventListener('pointercancel', release);
      btn.addEventListener('lostpointercapture', release);
      btn.addEventListener('contextmenu', (e) => e.preventDefault());
    });
  }

  function defaultSpawn() {
    return { ...data.start, name: data.meta.title || '일산 도심 산책', gu: '' };
  }

  /** Teleports the player + camera to a spawn point (default start or a dong). */
  function applySpawn(spawn, forDong = false) {
    const p = state.player;
    p.x = spawn.x;
    p.z = spawn.z;
    p.y = 0;
    p.vx = 0;
    p.vz = 0;
    p.vy = 0;
    p.grounded = true;
    p.yaw = spawn.yaw;
    state.camPan.x = 0;
    state.camPan.z = 0;
    state.mmPing = null;
    state.camYaw = spawn.yaw + Math.PI;
    const narrow = window.innerWidth < 700;
    state.camPitch = narrow ? 0.42 : 0.36;
    state.camDist = narrow ? 15.0 : 12.0;
    if (narrow) state.camYaw -= 0.3; // turn toward the shop-fronted side of the street
    state.camTarget.set(p.x, 1.52, p.z);
    const cp = Math.cos(state.camPitch);
    camera.position.set(
      p.x + Math.sin(state.camYaw) * cp * state.camDist,
      1.52 + Math.sin(state.camPitch) * state.camDist,
      p.z + Math.cos(state.camYaw) * cp * state.camDist
    );
    camera.lookAt(state.camTarget);
    clearWaypoint();
    closeShopsPanel();
    closeSearchDropdown();
    state.signCellKey = '';
    if (dom.title) {
      if (forDong) {
        dom.title.textContent = `${spawn.name} 산책`;
        dom.subtitle.textContent = `${spawn.gu ? spawn.gu + ' ' : ''}${spawn.name} · 가게·주소 검색과 길 안내`;
      } else {
        dom.title.textContent = data.meta.title || '일산 도심 산책';
        dom.subtitle.textContent = data.meta.subtitle || '';
      }
    }
    updateCharacter(performance.now());
    lastTime = performance.now();
    updateHud(1, performance.now());
    updateSigns(true);
    state.started = true;
  }

  async function initCity() {
    dom.loadingText.textContent = '도시 데이터를 불러오는 중…';
    dom.loading.classList.remove('is-error');
    try {
      const res = await fetch(DATA_URL);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      data = await res.json();
    } catch (err) {
      console.error('[city] data load failed', err);
      dom.loading.classList.add('is-error');
      dom.loadingText.textContent = '도시 데이터를 불러오지 못했어요.\n인터넷 연결을 확인한 뒤 새로고침해 주세요.';
      throw err;
    }

    setupRenderer();
    setupLights();
    state.bounds = data.bounds;
    buildGrid(data.buildings);

    buildGround();
    buildGroundDetails();
    buildBuildings();
    buildPoiGrid();
    setupSigns();
    buildProps();
    buildNpcs();
    buildCyclists();
    buildCharacter();
    buildBeacon();
    setupLabels();
    buildMinimap();
    setupCityUI();
    bindCityEvents();
    bindSearchUI();
    bindTouchControls();
    restoreMinimapSize();
    bindMinimapControls();

    inited = true;
    if (location.hostname === '127.0.0.1' || location.hostname === 'localhost') {
      window.__city = {
        state, data, camera, scene,
        props: {
          trees: state.treeCount, lamps: state.lampCount, cars: state.carCount,
          npcs: state.npcs ? state.npcs.length : 0, cyclists: state.cyclists ? state.cyclists.length : 0,
        },
      };
    }
    applySpawn(defaultSpawn(), false);
    dom.loading.classList.add('is-hidden');
    requestAnimationFrame(tickCity);
  }

  function enter(opts) {
    dom.root.setAttribute('aria-hidden', 'false');
    active = true;
    resetInput();
    const spawnCode = opts && opts.spawnCode;
    const afterReady = () => {
      resizeCity();
      if (spawnCode) {
        const sp = data.spawns && data.spawns[spawnCode];
        if (sp) {
          applySpawn(sp, true);
          showToast(`${sp.name}에서 시작합니다`);
        } else {
          applySpawn(defaultSpawn(), false);
          showToast('선택한 지역은 도시 탐험 구역 밖이라 일산 도심에서 시작합니다');
        }
      } else if (!state.started) {
        applySpawn(defaultSpawn(), false);
      }
    };
    if (!inited) {
      if (!initPromise) {
        initPromise = initCity().catch((err) => {
          initPromise = null;
          throw err;
        });
      }
      // (the error is surfaced below by the outer catch)
      return initPromise.then(afterReady).catch((err) => {
        console.error('[city] init failed', err);
        dom.loading.classList.add('is-error');
        dom.loadingText.textContent = `도시를 준비하지 못했어요.\n${err && err.message ? err.message : '다시 시도해 주세요.'}`;
      });
    }
    afterReady();
  }

  function exit() {
    active = false;
    resetInput();
    closeShopsPanel();
    state.camPan.x = 0;
    state.camPan.z = 0;
    if (state.searchQuery) setShopQuery('');
    if (dom.searchInput) dom.searchInput.blur();
    if (dom.shopSearchInput) dom.shopSearchInput.blur();
    if (canvas) canvas.style.cursor = 'grab';
    dom.root.setAttribute('aria-hidden', 'true');
  }

  return { enter, exit, isActive: () => active };
}
