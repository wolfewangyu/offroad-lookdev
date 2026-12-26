import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { fbm, valueNoise, tileFbm, mulberry32 } from './noise.js';

// 地形：车附近压平，远处缓慢起伏，外加一个参考视频里那种碎石土包。
export const MOUNDS = [{ x: 6.8, z: -1.6, h: 1.4, r: 2.4 }];

const smooth = THREE.MathUtils.smoothstep;

export function heightAt(x, z) {
  const flat = smooth(Math.hypot(x, z), 5.5, 16);
  let h = (fbm(x * 0.07 + 11.3, z * 0.07 - 4.2, 4) - 0.5) * 1.2 * flat;
  h += (valueNoise(x * 0.45, z * 0.45) - 0.5) * 0.08 * flat;
  for (const m of MOUNDS) {
    const dd = ((x - m.x) ** 2 + (z - m.z) ** 2) / (m.r * m.r);
    h += m.h * Math.exp(-dd * 1.6);
  }
  return h;
}

function snowMaskTexture() {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const n = tileFbm(x / size, y / size, 7, 5);
      const v = Math.round(255 * smooth(n, 0.5, 0.6));
      const i = (y * size + x) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4.5 / 30, 4.5 / 30);   // 遮罩约 30 米一循环，配合地面 UV（每 4.5 米一圈）
  return tex;
}

export function createTerrain(tex) {
  const size = 200;
  const segs = 320;
  const geo = new THREE.PlaneGeometry(size, size, segs, segs);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    pos.setY(i, heightAt(x, z));
    uv.setXY(i, x / 4.5, z / 4.5);
  }
  geo.computeVertexNormals();

  const groundMat = new THREE.MeshStandardMaterial({
    map: tex.groundMap,
    normalMap: tex.groundNor,
    roughnessMap: tex.groundArm,
    aoMap: tex.groundArm,
    roughness: 1,
    metalness: 0,
    normalScale: new THREE.Vector2(1.3, 1.3),
  });
  groundMat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', /* glsl */ `#include <map_fragment>
      // 同一张贴图再按更低的频率采样一遍，混进底色，打散近距离的平铺重复
      diffuseColor.rgb = mix(diffuseColor.rgb, texture2D(map, vMapUv * 0.19).rgb, 0.4);
      diffuseColor.rgb *= 0.85 + 0.3 * texture2D(map, vMapUv * 0.043).g;`);
  };

  const ground = new THREE.Mesh(geo, groundMat);
  ground.receiveShadow = true;

  // 雪：与地面同形、抬高 1.5 厘米的半透明层。遮罩决定雪斑形状，顶点透明度让陡坡上挂不住雪。
  const snowGeo = geo.clone();
  snowGeo.translate(0, 0.015, 0);
  const nrm = snowGeo.attributes.normal;
  const colors = new Float32Array(pos.count * 4);
  for (let i = 0; i < pos.count; i++) {
    colors[i * 4] = colors[i * 4 + 1] = colors[i * 4 + 2] = 1;
    colors[i * 4 + 3] = smooth(nrm.getY(i), 0.86, 0.97);
  }
  snowGeo.setAttribute('color', new THREE.BufferAttribute(colors, 4));
  const snowMat = new THREE.MeshStandardMaterial({
    map: tex.snowMap,
    normalMap: tex.snowNor,
    roughnessMap: tex.snowArm,
    aoMap: tex.snowArm,
    roughness: 1,
    metalness: 0,
    alphaMap: snowMaskTexture(),
    transparent: true,
    depthWrite: false,
    vertexColors: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const snow = new THREE.Mesh(snowGeo, snowMat);
  snow.receiveShadow = true;
  snow.renderOrder = 1;

  const group = new THREE.Group();
  group.add(ground, snow);
  return group;
}

function rockGeometry(seed) {
  let g = new THREE.IcosahedronGeometry(1, 2);
  g.deleteAttribute('normal');
  g = mergeVertices(g, 1e-4);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const z = p.getZ(i);
    const n = fbm(x * 1.6 + seed * 7.1 + z * 0.6, y * 1.6 + z * 1.1 - seed * 3.3, 4);
    const r = 0.62 + n * 0.85;
    p.setXYZ(i, x * r, y * r, z * r);
  }
  g.computeVertexNormals();
  return g;
}

export function createRocks(tex) {
  const rand = mulberry32(7);
  const items = [[], [], []];
  const add = (x, z, s) => items[Math.floor(rand() * 3)].push({ x, z, s, rx: (rand() - 0.5) * 0.8, ry: rand() * 6.283, rz: (rand() - 0.5) * 0.8 });
  for (let i = 0; i < 320; i++) {
    const r = 3 + Math.pow(rand(), 0.7) * 55;
    const a = rand() * 6.283;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (Math.abs(x) < 4.8 && Math.abs(z) < 2.6) continue;      // 不放在车底下
    add(x, z, 0.03 + Math.pow(rand(), 3) * 0.22);
  }
  for (let i = 0; i < 150; i++) {
    const m = MOUNDS[0];
    const r = Math.sqrt(rand()) * 3.4;
    const a = rand() * 6.283;
    add(m.x + Math.cos(a) * r, m.z + Math.sin(a) * r, 0.025 + Math.pow(rand(), 2.2) * 0.16);
  }

  const mat = new THREE.MeshStandardMaterial({
    map: tex.groundMap,
    normalMap: tex.groundNor,
    roughnessMap: tex.groundArm,
    roughness: 1,
    metalness: 0,
    color: 0xcfc8be,
    flatShading: true,     // 棱角分明的碎石比圆滑的卵石更像参考视频里的地面
  });
  const group = new THREE.Group();
  const dummy = new THREE.Object3D();
  items.forEach((list, k) => {
    const mesh = new THREE.InstancedMesh(rockGeometry(k + 1), mat, list.length);
    list.forEach((it, i) => {
      dummy.position.set(it.x, heightAt(it.x, it.z) + it.s * 0.12, it.z);
      dummy.rotation.set(it.rx, it.ry, it.rz);
      dummy.scale.set(it.s * (0.8 + rand() * 0.5), it.s * (0.55 + rand() * 0.4), it.s * (0.8 + rand() * 0.5));
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    });
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  });
  return group;
}

// 远山：不受场景雾影响的两圈剪影，底部融进地平线的雾色，顶部是雪。
// 顶点色里按「朝向太阳的程度」加了一点明暗，免得一整片死白。
export function createMountains(sunDir) {
  const group = new THREE.Group();
  const rings = [
    { r: 460, base: 6, amp: 80, seed: 3.1, freq: 2.4, haze: 0xb7c6d8, snow: 0xeef3f8 },
    { r: 330, base: 3, amp: 46, seed: 9.7, freq: 3.4, haze: 0xaebfd3, snow: 0xe2e9f1 },
  ];
  const ridge = (ring, a) => {
    const n = fbm(Math.cos(a) * ring.freq + ring.seed, Math.sin(a) * ring.freq + ring.seed * 2, 6);
    return ring.base + ring.amp * Math.pow(Math.max(0, n - 0.22) / 0.5, 1.5);
  };
  for (const ring of rings) {
    const segs = 360;
    const positions = [];
    const colors = [];
    const indices = [];
    const haze = new THREE.Color(ring.haze);
    const snow = new THREE.Color(ring.snow);
    const mid = haze.clone().lerp(snow, 0.45);
    const c = new THREE.Color();
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const cx = Math.cos(a);
      const sz = Math.sin(a);
      const h = ridge(ring, a);
      const slope = (ridge(ring, a + 0.004) - ridge(ring, a - 0.004)) / 0.008 / ring.r;   // 山脊沿方位角的变化率
      // 山体法线 ≈ 径向 - 切向 * 坡度；与太阳方向点乘得到明暗
      const lit = cx * sunDir.x + sz * sunDir.z + slope * (sz * sunDir.x - cx * sunDir.z);
      const shade = THREE.MathUtils.clamp(0.9 + 0.2 * lit, 0.62, 1.08);
      const x = cx * ring.r;
      const z = sz * ring.r;
      positions.push(x, -12, z, x * 0.985, h * 0.5, z * 0.985, x * 0.965, h, z * 0.965);
      colors.push(haze.r, haze.g, haze.b, mid.r * shade, mid.g * shade, mid.b * shade, snow.r * shade, snow.g * shade, snow.b * shade);
      if (i < segs) {
        const b = i * 3;
        indices.push(b, b + 3, b + 1, b + 1, b + 3, b + 4, b + 1, b + 4, b + 2, b + 2, b + 4, b + 5);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();     // 屏幕空间 AO 的法线缓冲需要法线，缺了会整片变黑
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, side: THREE.DoubleSide }));
    mesh.frustumCulled = false;
    group.add(mesh);
  }
  return group;
}

// 赛道旗：红白红三道杠的小旗，插在土包和车周围。
export function createFlags() {
  const group = new THREE.Group();
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#f2efe8';
  ctx.fillRect(0, 0, 128, 64);
  ctx.fillStyle = '#c0261f';
  ctx.fillRect(0, 0, 128, 22);
  ctx.fillRect(0, 42, 128, 22);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;

  const flagMat = new THREE.MeshStandardMaterial({ map: tex, side: THREE.DoubleSide, roughness: 0.85 });
  const poleMat = new THREE.MeshStandardMaterial({ color: 0xd9d9d9, roughness: 0.45, metalness: 0.7 });
  const poleGeo = new THREE.CylinderGeometry(0.016, 0.016, 1.5, 8);
  const flagGeo = new THREE.PlaneGeometry(0.56, 0.32, 8, 2);
  flagGeo.translate(0.29, 0, 0);
  const p = flagGeo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    p.setZ(i, Math.sin(x * 9) * 0.035 * (x / 0.56));
  }
  flagGeo.computeVertexNormals();

  // 避开默认机位（相机在 +X、-Z 一侧）到车之间的视线
  const spots = [[8.6, 1.2], [6.2, 2.3], [3.9, 3.6], [9.8, -0.4], [-4.8, -4.2], [-3.0, 6.5]];
  spots.forEach(([x, z], i) => {
    const y = heightAt(x, z);
    const pole = new THREE.Mesh(poleGeo, poleMat);
    pole.position.set(x, y + 0.72, z);
    pole.castShadow = true;
    const flag = new THREE.Mesh(flagGeo, flagMat);
    flag.position.set(x, y + 1.28, z);
    flag.rotation.y = 0.6 + i * 0.9;
    flag.castShadow = true;
    group.add(pole, flag);
  });
  return group;
}
