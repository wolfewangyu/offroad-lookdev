import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';

// 净化：NaN / Inf 会让泛光把一整片区域染成黑块，
// 所以进泛光之前先把它们清零，并限制单像素最大亮度。
const SanitizeShader = {
  uniforms: { tDiffuse: { value: null }, uMax: { value: 16.0 } },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uMax;
    varying vec2 vUv;
    void main() {
      vec4 c = texture2D(tDiffuse, vUv);
      if (any(isnan(c.rgb)) || any(isinf(c.rgb))) c.rgb = vec3(0.0);
      c.rgb = clamp(c.rgb, 0.0, uMax);
      gl_FragColor = c;
    }`
};

// 屏幕空间 AO 默认按半分辨率计算，再放大叠回全分辨率画面。
// 这一遍是整条后期链里最贵的：3200×1800 全分辨率实测约 200 ms，半分辨率后降到十几毫秒。
// 高画质档把它调回全分辨率并把采样加倍（setQuality）。
let aoScale = 0.5;
let aoSamples = 8;

/**
 * 后期链：渲染（HDR + MSAA）→ 屏幕空间环境遮蔽 → 净化 → 泛光 → 色调映射 + sRGB 输出。
 * 车身自带烘焙 AO；这里的 GTAO 负责车轮与地面、挡泥板与轮胎之间随姿态变化的那部分遮蔽。
 */
export function setupPost(renderer, scene, camera, opts = {}) {
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  const target = new THREE.WebGLRenderTarget(size.x, size.y, {
    type: THREE.HalfFloatType,
    samples: opts.msaa === false ? 0 : 4
  });

  const composer = new EffectComposer(renderer, target);
  composer.addPass(new RenderPass(scene, camera));

  let gtao = null;
  if (opts.ao) {
    gtao = new GTAOPass(scene, camera, size.x, size.y);
    gtao.updateGtaoMaterial({ radius: 0.45, distanceExponent: 1.4, thickness: 1.2, distanceFallOff: 1.0, scale: 1.15, samples: aoSamples });
    gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, radiusExponent: 1.5, rings: 2, samples: aoSamples });
    composer.addPass(gtao);
    sizeGtao();
  }

  composer.addPass(new ShaderPass(SanitizeShader));

  let bloom = null;
  if (opts.bloom !== false) {
    bloom = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), 0.12, 0.5, 1.0);
    composer.addPass(bloom);
  }
  composer.addPass(new OutputPass());

  function sizeGtao() {
    if (!gtao) return;
    const s = renderer.getDrawingBufferSize(new THREE.Vector2());
    gtao.setSize(Math.max(1, Math.round(s.x * aoScale)), Math.max(1, Math.round(s.y * aoScale)));
  }

  return {
    composer,
    bloom,
    gtao,
    // 画质档位切换：AO 的分辨率比例与采样数
    setQuality({ aoScale: scale, aoSamples: samples }) {
      aoScale = scale;
      if (gtao && samples !== aoSamples) {
        aoSamples = samples;
        gtao.updateGtaoMaterial({ samples });
        gtao.updatePdMaterial({ samples });
      }
      sizeGtao();
    },
    setSize(width, height, pixelRatio) {
      composer.setPixelRatio(pixelRatio);
      composer.setSize(width, height);
      sizeGtao();     // composer 会把 AO 也设成全分辨率，这里再压回当前档位的比例
    }
  };
}
