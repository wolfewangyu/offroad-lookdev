import * as THREE from 'three';

// Poly Haven 贴图（CC0）。地面与雪用常规 UV；车身材质的细节贴图走模型的 UV0（按米计），
// 所以关掉 flipY，并按 glTF 的约定翻转法线贴图的绿色通道（见 truck.js）。
export async function loadTextures(renderer) {
  const loader = new THREE.TextureLoader();
  const anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const load = (url, { srgb = false, gltf = false, repeat = 1 } = {}) =>
    loader.loadAsync(url).then((t) => {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.anisotropy = anisotropy;
      t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      if (gltf) t.flipY = false;
      t.repeat.set(repeat, repeat);
      return t;
    });

  const base = './assets/textures/';
  const g = `${base}rocks_ground_02/rocks_ground_02_`;
  const s = `${base}snow_02/snow_02_`;
  const m = `${base}blue_metal_plate/blue_metal_plate_`;
  const r = `${base}rubberized_track/rubberized_track_`;
  const snowRepeat = 4.5 / 3.2;   // 雪面贴图每 3.2 米平铺一次（地面 UV 每 4.5 米一圈）

  const [groundMap, groundNor, groundArm, snowMap, snowNor, snowArm, metalNor, metalArm, rubberNor, rubberArm] =
    await Promise.all([
      load(`${g}Diffuse_2k.jpg`, { srgb: true }),
      load(`${g}nor_gl_2k.jpg`),
      load(`${g}arm_2k.jpg`),
      load(`${s}Diffuse_2k.jpg`, { srgb: true, repeat: snowRepeat }),
      load(`${s}nor_gl_2k.jpg`, { repeat: snowRepeat }),
      load(`${s}arm_2k.jpg`, { repeat: snowRepeat }),
      load(`${m}nor_gl_1k.jpg`, { gltf: true, repeat: 0.8 }),
      load(`${m}arm_1k.jpg`, { gltf: true, repeat: 0.8 }),
      load(`${r}nor_gl_1k.jpg`, { gltf: true, repeat: 2.2 }),
      load(`${r}arm_1k.jpg`, { gltf: true, repeat: 2.2 }),
    ]);

  return { groundMap, groundNor, groundArm, snowMap, snowNor, snowArm, metalNor, metalArm, rubberNor, rubberArm };
}
