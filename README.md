# offroad-lookdev

验证 three.js 能不能做出参考视频里那台越野车的质感，为以后的 3D 交互空间项目探路。

车用 Blender 脚本建模，场景、材质和后期都是 three.js r187。结论：能做到同一量级，差距在资产和美术，不在渲染器。

![参考画面（左）与本项目（右）](renders/compare.jpg)

## 快速开始

```sh
cd offroad-lookdev
python3 -m http.server 8767
```

浏览器打开 <http://127.0.0.1:8767/>。不能直接双击 `index.html`：ES 模块、模型和贴图都要通过本地服务加载。three.js 放在 `vendor/` 里，断网也能跑。

| 操作 | 作用 |
|---|---|
| 左键拖动 / 右键拖动 / 滚轮 | 旋转 / 平移 / 缩放 |
| `1`–`5` | 参考机位 / 侧面 / 车轮特写 / 后侧 / 俯视 |
| `R` | 复位视角 |
| `H` | 显示/隐藏调节面板 |

面板第一项是画质档位；下面可以切显示模式（最终 / 白模 / 法线 / 烘焙 AO），调光照与色调、材质脏迹、后期和车轮转速。

地址参数：`?quality=high` 以高画质档启动；`?ao=0`、`?bloom=0`、`?shadow=0`、`?msaa=0`、`?gui=0` 逐项关掉；`?dpr=1` 强制渲染倍率；`?budget=4000000` 改内部渲染的像素上限。左下角状态栏显示画质档位、渲染分辨率和帧率。

## 结论

- **能做到同一量级。** 参考视频里的越野车本身就是一个网页端 demo，three.js 没有原理上的短板。
- **质感主要来自五件事**，按贡献排序：
  1. HDRI 打底，加一盏与 HDRI 太阳方向对齐的方向光（带阴影）。太阳圆盘从环境贴图里压掉，避免直射光算两遍。
  2. 烘焙 AO（第二套 UV，4096² 图集）。车身连同车轮和地面一起烘；车轮单独烘，转动时遮蔽不会跟着转。
  3. 材质分层：车漆用清漆加平铺的细节法线和粗糙度；脏迹在着色器里按「AO 暗处 + 离地高度 + 噪声」叠上去，脏的地方更粗糙、没有清漆。
  4. 几何细节：轮胎花纹、轮辋螺栓、铆钉、栏杆、弹簧都是真几何，约 10.8 万三角面。
  5. 后期链：MSAA → 屏幕空间 AO → 泛光 → ACES。
- **流畅度取决于显卡和渲染分辨率**，后期每一遍都按像素计费。实测见下一节。
- **和参考的差距**在资产和美术：
  - 车是脚本建的，板面平、细节少；参考车的面板、贴花、底部机械结构密得多。
  - 轮胎和轮辋用通用平铺贴图，不是专门画的。
  - 没有扬尘和车辙；地面只有低频起伏加法线贴图，没有视差。
  - 参考画面更暗、对比更强、镜头更贴近。

## 画质档位与性能

| | 标准 | 高画质 |
|---|---|---|
| 内部渲染分辨率 | 不超过 220 万像素（约 1920×1150） | 屏幕原生分辨率，最多 2 倍 |
| 屏幕空间 AO | 半分辨率，8 次采样 | 全分辨率，16 次采样 |
| 阴影贴图 | 4096² | 8192² |
| 各向异性过滤 | 8× | 16× |

M4、无头 Chrome 实测每帧耗时：

| 渲染分辨率 | 标准 | 高画质 |
|---|---|---|
| 1600×900 | 13.6 ms | 16.9 ms |
| 1977×1112（Retina 屏，标准档的默认值） | 19.5 ms | — |
| 3200×1800 | 48.8 ms | 60.9 ms |

高画质档是给独显准备的；M4 上跑 4K 要 61 ms。两档在同一窗口下的对比见 `renders/compare_quality.jpg`。

## 画面是怎么搭的

| 环节 | 做法 | 文件 |
|---|---|---|
| 模型 | Blender Python 脚本：倒角 + 加权法线；UV0 按米平铺，UV1 智能展开后烘焙 AO | `blender/build_truck.py` |
| 材质 | 按 GLB 材质名换成 PBR 材质，注入脏迹着色器 | `src/truck.js` |
| 地形 | 位移地面、雪层（噪声遮罩，陡坡挂不住雪）、实例化碎石、远山、赛道旗 | `src/terrain.js` |
| 光照 | HDRI 环境与背景，太阳方向自动提取，阴影 | `src/main.js` |
| 后期 | MSAA、屏幕空间 AO、净化、泛光、色调映射 | `src/post.js` |

## 目录

```
index.html              页面与 importmap
src/                    main.js 场景、面板与画质档位 · truck.js 车身材质 · terrain.js 地形 · post.js 后期 · textures.js 贴图 · noise.js 噪声
assets/models/          truck.glb（5.3 MB）· truck_ao.png（4096²，6.6 MB）
assets/hdri/            天空 HDRI：2k 用于环境光，4k 用于背景
assets/textures/        地面、雪、金属漆、橡胶的 PBR 贴图
blender/build_truck.py  建模、烘焙、导出脚本
tools/                  fetch_assets.py 下载贴图 · shot.mjs 无头截图 · probe.mjs 页面内调试
renders/                final_*.png 成品截图 · compare.jpg 与参考并排 · compare_quality.jpg 两档画质对比 · blender_*.png 模型的 Cycles 预览
vendor/three/           three.js r187 及用到的 addons（本地化）
reference/              参考视频（只在本地，不纳入仓库）
```

## 重新生成

```sh
# 贴图（只下载缺失的）
python3 tools/fetch_assets.py

# 模型 + AO（约 100 秒）
/Applications/Blender.app/Contents/MacOS/Blender -b -P blender/build_truck.py -- --ao=4096 --samples=48
# 加 --preview 额外渲染四张 Cycles 预览；加 --no-bake 跳过烘焙

# 截图（需要先启动本地服务）
cd tools && npm i && cd ..            # 只装一次 puppeteer-core
node tools/shot.mjs http://127.0.0.1:8767/ ref,wheel renders/final
node tools/shot.mjs http://127.0.0.1:8767/ wheel renders/q_high '{"quality":"high"}'
```

不要用 `/opt/homebrew/bin/blender` 这个软链接启动：Blender 5.2 通过它找不到自带的 Python 和数据文件，直接运行 App 里的可执行文件即可。

## 素材与许可

贴图和 HDRI 全部来自 [Poly Haven](https://polyhaven.com)，CC0：

| 用途 | 资产 |
|---|---|
| 天空 | kloofendal_48d_partly_cloudy_puresky |
| 地面 | rocks_ground_02 |
| 雪 | snow_02 |
| 车漆细节 | blue_metal_plate |
| 橡胶细节 | rubberized_track |

模型、AO 贴图和代码为本项目自制。three.js 为 MIT 许可（`vendor/three/LICENSE`）。

## 下一步

- 换成正式建模的资产，带法线、AO、曲率贴图，用曲率做边缘磨损。
- 给轮胎和轮辋做专属贴图。
- 加扬尘和车辙。
- 地面加视差。
- 自适应分辨率：按实测帧时间升降渲染分辨率，硬件再弱也能保住帧率。

## three.js r187 的坑

- **`HDRLoader` 不设置贴图映射。** 直接把加载结果赋给 `scene.background`，three.js 会当成普通图片铺满屏幕，镜头怎么转天空都不动。必须自己设 `texture.mapping = THREE.EquirectangularReflectionMapping`。
- **`GTAOPass` 渲染完会把 `scene.overrideMaterial` 清空。** 用它做显示模式切换会失效，改为逐网格换材质。
- **r187 已移除 `PCFSoftShadowMap`**，用 `PCFShadowMap`。
- **阴影不必每帧重画。** 场景基本静止，`shadowMap.autoUpdate = false`，只在太阳方向或车轮变化时更新。
- **AO 图集里隐藏面占了不少面积**（车身底面、底盘等被挡住的面）。正式资产应在展开前删掉不可见的面。
