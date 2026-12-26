import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import GUI from 'three/addons/libs/lil-gui.module.min.js';
import { setupPost } from './post.js';
import { loadTextures } from './textures.js';
import { setupTruck } from './truck.js';
import { createTerrain, createMountains, createRocks, createFlags } from './terrain.js';

// 排查用：地址后面加 ?ao=0 / ?bloom=0 / ?shadow=0 / ?msaa=0 / ?gui=0 逐项关掉；?dpr=1 降低渲染分辨率；?quality=high 以高画质档启动
const query = new URLSearchParams(location.search);
const on = (k) => query.get(k) !== '0';
const opts = { bloom: on('bloom'), ao: on('ao'), shadow: on('shadow'), msaa: on('msaa'), gui: on('gui') };

const statusEl = document.getElementById('status');
const setStatus = (text, isError = false) => {
  statusEl.textContent = text;
  statusEl.classList.toggle('err', isError);
};

// 画质档位。标准档把内部渲染限制在 220 万像素以内、屏幕空间 AO 半分辨率；
// 高画质档放开到屏幕原生分辨率（最多 2 倍）、AO 全分辨率且采样加倍、阴影贴图 8192²、各向异性过滤 16×。
const QUALITY = {
  standard: { label: '标准', budget: 2.2e6, aoScale: 0.5, aoSamples: 8, shadowMap: 4096, anisotropy: 8 },
  high: { label: '高画质', budget: Infinity, aoScale: 1, aoSamples: 16, shadowMap: 8192, anisotropy: 16 },
};

// ---------- 可调参数（面板只改这里，applyLook 负责同步到场景） ----------
const look = {
  quality: QUALITY[query.get('quality')] ? query.get('quality') : 'standard',
  view: 'final',
  toneMapping: 'ACES',
  exposure: 0.85,
  env: 1.0,
  sun: 3.5,
  skyRotation: 0,
  dirt: 0.9,
  crevice: 0.45,
  clearcoat: 0.5,
  bloom: 0.12,
  bloomRadius: 0.5,
  bloomThreshold: 1.0,
  ao: 1.0,
  aoRadius: 0.45,
  wheelSpeed: 0,
};
let DEFAULTS = { ...look };   // 加载完成后按 HDRI 里的太阳方位重设一次

const VIEWS = {
  ref: { pos: [9.6, 1.5, -6.6], target: [0.3, 1.95, 0] },
  side: { pos: [0, 2.0, -12.5], target: [0, 2.0, 0] },
  wheel: { pos: [4.9, 1.15, -4.3], target: [2.3, 1.1, -1.4] },
  rear: { pos: [-9.0, 2.6, 6.0], target: [0, 2.0, 0] },
  top: { pos: [7, 9, -9], target: [0, 1, 0] },
};

const TONE = {
  ACES: THREE.ACESFilmicToneMapping,
  AgX: THREE.AgXToneMapping,
  Neutral: THREE.NeutralToneMapping,
  Linear: THREE.LinearToneMapping,
};

// ---------- 渲染器 ----------
const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });   // 抗锯齿交给后期链里的 MSAA

// 内部渲染分辨率：标准档不超过 220 万像素（约 1920×1150）。Retina 屏按 2 倍渲染时像素数是 1080p 的三四倍，
// 而抗锯齿、泛光、屏幕空间 AO 都按像素计费，3200×1800 实测会掉到个位数帧率。
// ?dpr=2 强制指定倍率；?budget=3000000 改像素上限（两档都生效）。
const FORCED_BUDGET = Number(query.get('budget'));
function computePixelRatio() {
  const forced = Number(query.get('dpr'));
  if (forced) return forced;
  const budget = FORCED_BUDGET || QUALITY[look.quality].budget;
  const css = Math.max(window.innerWidth * window.innerHeight, 1);
  return Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(budget / css));
}
let pixelRatio = computePixelRatio();
renderer.setPixelRatio(pixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = TONE[look.toneMapping];
renderer.toneMappingExposure = look.exposure;
renderer.shadowMap.enabled = opts.shadow;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false;    // 场景基本静止，阴影只在太阳方向或车轮变化时重画
renderer.shadowMap.needsUpdate = true;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0xb9c7d6, 0.018);

// ---------- 相机 + 鼠标控制 ----------
const camera = new THREE.PerspectiveCamera(38, window.innerWidth / window.innerHeight, 0.2, 1500);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.minDistance = 2.5;
controls.maxDistance = 70;

// 不让相机钻到地面以下：按「目标点高度 + 当前距离」动态算俯仰上限
const MIN_CAMERA_Y = 0.25;
function limitPolarAngle() {
  const dist = Math.max(camera.position.distanceTo(controls.target), 1e-3);
  const cos = (MIN_CAMERA_Y - controls.target.y) / dist;
  controls.maxPolarAngle = Math.acos(THREE.MathUtils.clamp(cos, -1, 1));
}

function setView(name) {
  const v = VIEWS[name] || VIEWS.ref;
  camera.position.set(...v.pos);
  controls.target.set(...v.target);
  limitPolarAngle();
  controls.update();
}
setView('ref');

// ---------- HDRI 工具 ----------
// 找到天空里最亮的位置当作太阳方向，后面用它摆方向光
function findSun(hdr) {
  const { data, width, height } = hdr.image;
  const toF = THREE.DataUtils.fromHalfFloat;
  const lum = (x, y) => {
    const i = (y * width + x) * 4;
    return toF(data[i]) + toF(data[i + 1]) + toF(data[i + 2]);
  };
  let best = 0;
  let bx = 0;
  let by = 0;
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      const l = lum(x, y);
      if (l > best) {
        best = l;
        bx = x;
        by = y;
      }
    }
  }
  // 只取最亮的一小团（太阳圆盘本身），阈值放高，避免把旁边被照亮的云也算进来
  let sx = 0;
  let sy = 0;
  let sw = 0;
  for (let y = Math.max(0, by - 40); y < Math.min(height, by + 40); y++) {
    for (let x = Math.max(0, bx - 40); x < Math.min(width, bx + 40); x++) {
      const l = lum(x, y);
      if (l > best * 0.9) {
        sx += x;
        sy += y;
        sw += 1;
      }
    }
  }
  const u = (sx / sw + 0.5) / width;
  const v = 1 - (sy / sw + 0.5) / height;     // 贴图 flipY，第一行在底部
  const phi = (u - 0.5) * Math.PI * 2;
  const lat = (v - 0.5) * Math.PI;
  return new THREE.Vector3(Math.cos(phi) * Math.cos(lat), Math.sin(lat), Math.sin(phi) * Math.cos(lat));
}

// 把 HDRI 里的太阳圆盘压到 limit 以内：太阳的直射改由方向光提供（带阴影），环境光只留天空
function clampHDR(hdr, limit) {
  const { data } = hdr.image;
  const h = THREE.DataUtils.toHalfFloat(limit);
  for (let i = 0; i < data.length; i++) {
    if (data[i] < 0x8000 && data[i] > h) data[i] = h;   // 0x8000 以上是负数
  }
  hdr.needsUpdate = true;
}

// ---------- 场景状态 ----------
let truck = null;
let sun = null;
let sun0 = new THREE.Vector3(0, 1, 0);
let post = null;
let aoView = null;
let textures = null;

// 状态栏：模型信息 · 画质档位 · 渲染分辨率 · 帧率
let baseStatus = '';
let lastFps = 0;
function showStatus(fps = lastFps) {
  lastFps = fps;
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  setStatus(`${baseStatus} · ${QUALITY[look.quality].label} · 渲染 ${size.x}×${size.y}${fps ? ` · ${Math.round(fps)} fps` : ''}`);
}

function sunDirection() {
  const a = THREE.MathUtils.degToRad(look.skyRotation);
  const phi = Math.atan2(sun0.z, sun0.x) - a;
  const lat = Math.asin(THREE.MathUtils.clamp(sun0.y, -1, 1));
  return new THREE.Vector3(Math.cos(phi) * Math.cos(lat), Math.sin(lat), Math.sin(phi) * Math.cos(lat));
}

function applyLook() {
  renderer.shadowMap.needsUpdate = true;
  renderer.toneMapping = TONE[look.toneMapping];
  renderer.toneMappingExposure = look.exposure;
  scene.environmentIntensity = look.env;
  const a = THREE.MathUtils.degToRad(look.skyRotation);
  scene.environmentRotation.y = a;
  scene.backgroundRotation.y = a;
  if (sun) {
    sun.intensity = look.sun;
    sun.position.copy(sunDirection()).multiplyScalar(45).add(sun.target.position);
  }
  if (truck) {
    truck.shared.uDirt.value = look.dirt;
    truck.shared.uCrevice.value = look.crevice;
    truck.setClearcoat(look.clearcoat);
  }
  if (post) {
    if (post.bloom) {
      post.bloom.strength = look.bloom;
      post.bloom.radius = look.bloomRadius;
      post.bloom.threshold = look.bloomThreshold;
    }
    if (post.gtao) {
      post.gtao.enabled = look.ao > 0;
      post.gtao.blendIntensity = look.ao;
      post.gtao.updateGtaoMaterial({ radius: look.aoRadius });
    }
  }
  applyViewMode();
}

// 显示模式：逐个网格换材质。不用 scene.overrideMaterial——屏幕空间 AO 那一遍渲染结束后会把它清空。
function applyViewMode() {
  const m = look.view === 'clay' ? CLAY : look.view === 'normal' ? NORMAL : look.view === 'ao' ? aoView : null;
  scene.traverse((o) => {
    if (!o.isMesh) return;
    if (!o.userData.mat) o.userData.mat = o.material;
    o.material = m || o.userData.mat;
  });
}

// 画质档位：分辨率、屏幕空间 AO、阴影贴图、各向异性过滤
function applyQuality() {
  const q = QUALITY[look.quality];
  pixelRatio = computePixelRatio();
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight);
  if (post) {
    post.setQuality({ aoScale: q.aoScale, aoSamples: q.aoSamples });
    post.setSize(window.innerWidth, window.innerHeight, pixelRatio);
  }
  if (sun) {
    const size = Math.min(q.shadowMap, renderer.capabilities.maxTextureSize);
    if (sun.shadow.mapSize.x !== size) {
      sun.shadow.mapSize.set(size, size);
      sun.shadow.radius = (2.5 * size) / 4096;     // 半径按贴图边长等比放大，阴影软硬不变
      if (sun.shadow.map) {
        sun.shadow.map.dispose();
        sun.shadow.map = null;
      }
      renderer.shadowMap.needsUpdate = true;
    }
  }
  if (textures) {
    const max = renderer.capabilities.getMaxAnisotropy();
    for (const t of Object.values(textures)) {
      const a = Math.min(q.anisotropy, max);
      if (t.anisotropy !== a) {
        t.anisotropy = a;
        t.needsUpdate = true;
      }
    }
  }
  showStatus();
}

const CLAY = new THREE.MeshStandardMaterial({ color: 0xb9b9b9, roughness: 0.7, metalness: 0 });
const NORMAL = new THREE.MeshNormalMaterial();

// ---------- 加载 ----------
async function init() {
  setStatus('正在加载 HDRI、贴图与模型…');
  const hdrLoader = new HDRLoader();
  const hdri = './assets/hdri/kloofendal_48d_partly_cloudy_puresky_';
  const [hdrEnv, hdrBg, tex, gltf, aoTex] = await Promise.all([
    hdrLoader.loadAsync(`${hdri}2k.hdr`),
    hdrLoader.loadAsync(`${hdri}4k.hdr`),
    loadTextures(renderer),
    new GLTFLoader().loadAsync('./assets/models/truck.glb'),
    new THREE.TextureLoader().loadAsync('./assets/models/truck_ao.png'),
  ]);

  // HDRLoader 不设置贴图映射。背景要按全景天空处理，必须自己标成等距柱状投影，
  // 否则 three.js 会把它当成普通图片铺满屏幕，镜头怎么转天空都不动。
  hdrEnv.mapping = THREE.EquirectangularReflectionMapping;
  hdrBg.mapping = THREE.EquirectangularReflectionMapping;
  textures = tex;

  // 天空与环境光
  sun0 = findSun(hdrEnv);
  clampHDR(hdrEnv, 10);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromEquirectangular(hdrEnv).texture;
  clampHDR(hdrBg, 60);        // 背景里的太阳圆盘仍保留，但限制亮度，免得泛光把半个天空冲白
  scene.background = hdrBg;
  // 让太阳落在车头左前方（方位角 -60°），默认机位下车身左侧面和车头都受光
  look.skyRotation = Math.round(THREE.MathUtils.radToDeg(Math.atan2(sun0.z, sun0.x)) + 60);
  DEFAULTS = { ...look };

  // 太阳：方向取自 HDRI，阴影只覆盖车周围
  sun = new THREE.DirectionalLight(0xfff0dc, look.sun);
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 4096);
  Object.assign(sun.shadow.camera, { left: -14, right: 14, top: 14, bottom: -14, near: 1, far: 110 });
  sun.shadow.bias = -0.0003;
  sun.shadow.normalBias = 0.04;
  sun.shadow.radius = 2.5;
  sun.target.position.set(0, 1, 0);
  scene.add(sun, sun.target);

  // 地形
  scene.add(createTerrain(tex), createRocks(tex), createMountains(sunDirection()), createFlags());

  // 车
  const root = gltf.scene;
  root.position.y = -0.03;
  truck = setupTruck(root, tex, aoTex, look);
  scene.add(root);

  aoView = new THREE.ShaderMaterial({
    uniforms: { aoMap: { value: aoTex } },
    vertexShader: /* glsl */ `
      attribute vec2 uv1;
      varying vec2 vUv1;
      void main() {
        vUv1 = uv1;
        vec4 p = vec4(position, 1.0);
        #ifdef USE_INSTANCING
          p = instanceMatrix * p;
        #endif
        gl_Position = projectionMatrix * modelViewMatrix * p;
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D aoMap;
      varying vec2 vUv1;
      void main() {
        gl_FragColor = vec4(vec3(texture2D(aoMap, vUv1).r), 1.0);
      }`,
  });

  post = setupPost(renderer, scene, camera, opts);
  applyQuality();
  applyLook();
  buildGui();

  let triangles = 0;
  root.traverse((o) => {
    if (o.isMesh) triangles += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3;
  });
  baseStatus = `已加载：车 ${Math.round(triangles)} 个三角面 · 太阳高度角 ${Math.round(THREE.MathUtils.radToDeg(Math.asin(sun0.y)))}°`;
  showStatus(0);

  const timer = new THREE.Timer();
  let last = performance.now();
  let acc = 0;
  let frames = 0;
  renderer.setAnimationLoop((time) => {
    timer.update(time);
    const dt = Math.min(timer.getDelta(), 0.1);
    limitPolarAngle();
    controls.update();
    if (look.wheelSpeed) {
      for (const w of truck.wheels) w.rotateZ(look.wheelSpeed * dt);
      renderer.shadowMap.needsUpdate = true;
    }
    post.composer.render();
    const now = performance.now();
    acc += now - last;
    last = now;
    frames++;
    if (acc >= 500) {
      showStatus((1000 * frames) / acc);
      acc = 0;
      frames = 0;
    }
  });
  window.__ready = true;
}

// ---------- 调节面板 ----------
let gui = null;
function buildGui() {
  gui = new GUI({ title: '越野车质感 · 调节' });
  gui.add(look, 'quality', { '标准': 'standard', '高画质': 'high' }).name('画质档位').onChange(() => {
    applyQuality();
    applyLook();
  });
  const view = gui.addFolder('视图');
  view.add(look, 'view', { '最终效果': 'final', '白模': 'clay', '法线': 'normal', '烘焙 AO': 'ao' }).name('显示模式').onChange(applyLook);
  view.add({ go: () => setView('ref') }, 'go').name('参考机位（1）');
  view.add({ go: () => setView('side') }, 'go').name('侧面（2）');
  view.add({ go: () => setView('wheel') }, 'go').name('车轮特写（3）');
  view.add({ go: () => setView('rear') }, 'go').name('后侧（4）');
  view.add({ go: () => setView('top') }, 'go').name('俯视（5）');

  const light = gui.addFolder('光照与色调');
  light.add(look, 'exposure', 0.2, 2.5, 0.01).name('曝光').onChange(applyLook);
  light.add(look, 'env', 0, 3, 0.01).name('环境光强度').onChange(applyLook);
  light.add(look, 'sun', 0, 10, 0.01).name('太阳强度').onChange(applyLook);
  light.add(look, 'skyRotation', -180, 180, 1).name('天空旋转（度）').onChange(applyLook);
  light.add(look, 'toneMapping', { 'ACES 胶片': 'ACES', 'AgX': 'AgX', 'Neutral 中性': 'Neutral', '线性': 'Linear' }).name('色调映射').onChange(applyLook);

  const material = gui.addFolder('材质');
  material.add(look, 'dirt', 0, 1.5, 0.01).name('脏迹').onChange(applyLook);
  material.add(look, 'crevice', 0, 1, 0.01).name('缝隙压暗').onChange(applyLook);
  material.add(look, 'clearcoat', 0, 1, 0.01).name('清漆').onChange(applyLook);

  const postFolder = gui.addFolder('后期');
  postFolder.add(look, 'ao', 0, 1, 0.01).name('屏幕 AO 强度').onChange(applyLook);
  postFolder.add(look, 'aoRadius', 0.1, 2, 0.01).name('屏幕 AO 半径').onChange(applyLook);
  postFolder.add(look, 'bloom', 0, 1, 0.01).name('泛光强度').onChange(applyLook);
  postFolder.add(look, 'bloomThreshold', 0, 3, 0.01).name('泛光阈值').onChange(applyLook);

  gui.add(look, 'wheelSpeed', -3, 3, 0.01).name('车轮转速');
  gui.add({ reset: () => setView('ref') }, 'reset').name('复位视角（R）');
  gui.add({
    reset: () => {
      const qualityChanged = look.quality !== DEFAULTS.quality;
      Object.assign(look, DEFAULTS);
      gui.controllersRecursive().forEach((c) => c.updateDisplay());
      if (qualityChanged) applyQuality();
      applyLook();
    },
  }, 'reset').name('恢复默认参数');
  window.gui = gui;
  light.close();
  material.close();
  postFolder.close();
  if (!opts.gui) gui.hide();
}

// ---------- 键盘 ----------
window.addEventListener('keydown', (e) => {
  if (e.key === 'r' || e.key === 'R') setView('ref');
  if (e.key === 'h' || e.key === 'H') gui.show(gui._hidden);
  const n = Number(e.key);
  if (n >= 1 && n <= 5) setView(Object.keys(VIEWS)[n - 1]);
});

// ---------- 自适应 ----------
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  pixelRatio = computePixelRatio();
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight);
  if (post) post.setSize(window.innerWidth, window.innerHeight, pixelRatio);
});

// 控制台 / 截图脚本用
Object.assign(window, {
  __THREE: THREE,
  __renderer: renderer,
  __scene: scene,
  __camera: camera,
  __controls: controls,
  __getLook: () => ({ ...look }),
  __applyLook: (o) => {
    const qualityChanged = o.quality !== undefined && o.quality !== look.quality;
    Object.assign(look, o);
    if (gui) gui.controllersRecursive().forEach((c) => c.updateDisplay());
    if (qualityChanged) applyQuality();
    applyLook();
  },
  __post: () => post,
  __setView: (name) => {
    setView(name);
    if (post) post.composer.render();
  },
  __renderOnce: () => post && post.composer.render(),
  __sunInfo: () => ({
    phi0: THREE.MathUtils.radToDeg(Math.atan2(sun0.z, sun0.x)),
    elev: THREE.MathUtils.radToDeg(Math.asin(sun0.y)),
    sun0: sun0.toArray(),
    dir: sunDirection().toArray(),
    rotation: look.skyRotation,
  }),
  // 排查太阳方向用：相机在车顶上方向太阳方向看
  __lookAtSun: () => {
    camera.position.set(0, 6, 0);
    controls.target.copy(camera.position).add(sunDirection());
    limitPolarAngle();     // 先放开俯仰上限，否则相机会被上一帧的限制卡在低角度
    controls.update();
    if (post) post.composer.render();
  },
});

init()
  .catch((err) => {
    console.error(err);
    setStatus(`加载失败：${err && err.message ? err.message : err}（请通过本地服务打开页面，不能直接双击 index.html）`, true);
    window.__error = String(err && err.message ? err.message : err);
  });
