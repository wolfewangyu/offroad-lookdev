import * as THREE from 'three';

// 车身材质：在标准 PBR 材质上叠一层「脏迹」——
//   · 缝隙积灰：烘焙 AO 越暗的地方灰越多
//   · 下部积灰：离地越低越脏
//   · 噪声打散：避免出现均匀的渐变
// 脏的地方更粗糙、没有清漆和金属感。uDirt / uCrevice / uDust 由面板统一控制。

const PARS = /* glsl */ `
uniform float uDirt;
uniform float uCrevice;
uniform vec3 uDust;
varying vec3 vWPos;
float dHash(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}
float dNoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(dHash(i), dHash(i + vec3(1, 0, 0)), f.x), mix(dHash(i + vec3(0, 1, 0)), dHash(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(dHash(i + vec3(0, 0, 1)), dHash(i + vec3(1, 0, 1)), f.x), mix(dHash(i + vec3(0, 1, 1)), dHash(i + vec3(1, 1, 1)), f.x), f.y),
    f.z);
}
`;

function addDirt(material, scale, shared) {
  material.defines = material.defines || {};
  material.defines.DIRT_SCALE = scale.toFixed(2);
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uDirt = shared.uDirt;
    shader.uniforms.uCrevice = shared.uCrevice;
    shader.uniforms.uDust = shared.uDust;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${PARS}`)
      .replace('#include <map_fragment>', /* glsl */ `#include <map_fragment>
        float dAo = 1.0;
        #ifdef USE_AOMAP
          dAo = texture2D(aoMap, vAoMapUv).r;
        #endif
        float dN = dNoise(vWPos * 2.3) * 0.6 + dNoise(vWPos * 7.3) * 0.4;
        float dLow = 1.0 - smoothstep(0.3, 3.4, vWPos.y);
        // 竖向拉长的噪声：立面上的流挂污渍
        float dStreak = smoothstep(0.52, 0.9, dNoise(vec3(vWPos.x * 3.1, vWPos.y * 0.55, vWPos.z * 3.1)));
        float dirt = clamp((1.0 - dAo) * 1.15 + dLow * 0.6 + (dN - 0.5) * 0.75 + dStreak * 0.42, 0.0, 1.0);
        dirt = smoothstep(0.42, 1.0, dirt) * uDirt * DIRT_SCALE;
        diffuseColor.rgb *= mix(1.0, dAo, uCrevice);
        diffuseColor.rgb = mix(diffuseColor.rgb, uDust, dirt);`)
      .replace('#include <roughnessmap_fragment>', /* glsl */ `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.96, dirt);`)
      .replace('#include <metalnessmap_fragment>', /* glsl */ `#include <metalnessmap_fragment>
        metalnessFactor = mix(metalnessFactor, 0.0, dirt);`)
      .replace('#include <lights_physical_fragment>', /* glsl */ `#include <lights_physical_fragment>
        #ifdef USE_CLEARCOAT
          material.clearcoat *= 1.0 - dirt;
          material.clearcoatRoughness = mix(material.clearcoatRoughness, 0.9, dirt);
        #endif`);
  };
  material.customProgramCacheKey = () => 'truck-dirt';
  return material;
}

/**
 * 按 GLB 里的材质名替换成 PBR 材质。
 * 模型带两套 UV：UV0 按米平铺细节贴图，UV1 是烘焙 AO 的图集。
 */
export function setupTruck(root, tex, aoTex, look) {
  aoTex.channel = 1;
  aoTex.flipY = false;
  aoTex.colorSpace = THREE.NoColorSpace;
  aoTex.anisotropy = 4;

  const shared = {
    uDirt: { value: look.dirt },
    uCrevice: { value: look.crevice },
    uDust: { value: new THREE.Color(0x7d766a) },
  };

  // 细节法线贴在 glTF 约定的 UV 上（V 向下），绿色通道要跟着翻转
  const ns = (s) => new THREE.Vector2(s, -s);
  const paints = [];
  const paint = (color, { rough = 1.5, bump = 0.25, coat = 1, dirt = 1 } = {}) => {
    const m = new THREE.MeshPhysicalMaterial({
      color,
      roughness: rough,                 // 乘在贴图粗糙度上（贴图均值约 0.29）
      metalness: 0,
      roughnessMap: tex.metalArm,
      normalMap: tex.metalNor,
      normalScale: ns(bump),
      clearcoat: coat * look.clearcoat,
      clearcoatRoughness: 0.18,
      aoMap: aoTex,
    });
    m.userData.coat = coat;
    paints.push(m);
    return addDirt(m, dirt, shared);
  };

  const materials = {
    paint_white: paint(0xe4dfd2, { rough: 1.55, dirt: 1.0 }),
    paint_red: paint(0x7e1a17, { rough: 1.45, dirt: 1.0 }),
    paint_orange: paint(0xd07a12, { rough: 1.35, bump: 0.3, dirt: 0.5 }),
    paint_yellow: paint(0xe2b62e, { rough: 1.45, dirt: 0.9 }),
    chassis_red: paint(0xb3261c, { rough: 1.75, bump: 0.35, coat: 0.4, dirt: 1.3 }),
    rubber: addDirt(new THREE.MeshStandardMaterial({
      color: 0x101112,
      roughness: 1.0,
      metalness: 0,
      roughnessMap: tex.rubberArm,
      normalMap: tex.rubberNor,
      normalScale: ns(0.8),
      aoMap: aoTex,
    }), 1.05, shared),
    metal_dark: addDirt(new THREE.MeshStandardMaterial({
      color: 0x1b1d20,
      roughness: 1.7,
      metalness: 0.85,
      roughnessMap: tex.metalArm,
      normalMap: tex.metalNor,
      normalScale: ns(0.4),
      aoMap: aoTex,
    }), 1.1, shared),
    chrome: addDirt(new THREE.MeshStandardMaterial({
      color: 0xd8d8d8,
      roughness: 0.16,
      metalness: 1,
      aoMap: aoTex,
    }), 0.8, shared),
    plastic_black: addDirt(new THREE.MeshStandardMaterial({
      color: 0x0c0c0d,
      roughness: 0.6,
      metalness: 0,
      aoMap: aoTex,
    }), 1.0, shared),
    glass: new THREE.MeshPhysicalMaterial({
      color: 0x1f6f72,
      roughness: 0.06,
      metalness: 0.9,
      aoMap: aoTex,
      envMapIntensity: 1.25,
    }),
    light: new THREE.MeshStandardMaterial({
      color: 0xfff1d0,
      emissive: 0xffe2a8,
      emissiveIntensity: 5,
      roughness: 0.4,
    }),
  };

  const wheels = [];
  root.traverse((o) => {
    if (o.isMesh) {
      const m = materials[o.material.name];
      if (m) o.material = m;
      o.castShadow = true;
      o.receiveShadow = true;
    }
    if (/^wheel_\d+$/.test(o.name)) wheels.push(o);
  });

  return {
    shared,
    wheels,
    materials,
    setClearcoat(v) {
      for (const m of paints) m.clearcoat = m.userData.coat * v;
    },
  };
}
