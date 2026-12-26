#!/usr/bin/env python3
"""下载 Poly Haven（CC0）贴图与 HDRI 到 assets/。

用法：python3 tools/fetch_assets.py            # 只下载缺失的文件
      python3 tools/fetch_assets.py --list     # 打印每个资产可用的贴图通道

来源：https://polyhaven.com ，全部为 CC0，可离线随项目分发。
"""
import json
import os
import sys
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
UA = {"User-Agent": "offroad-lookdev/1.0"}

# (类型, 资产 ID, 分辨率, 需要的通道)
ASSETS = [
    ("hdri", "kloofendal_48d_partly_cloudy_puresky", ["2k", "4k"], None),
    ("tex", "rocks_ground_02", "2k", ["Diffuse", "nor_gl", "arm", "Displacement"]),
    ("tex", "snow_02", "2k", ["Diffuse", "nor_gl", "arm"]),
    ("tex", "blue_metal_plate", "1k", ["Diffuse", "nor_gl", "arm"]),
    ("tex", "rubberized_track", "1k", ["nor_gl", "arm"]),
]


def api(path):
    req = urllib.request.Request("https://api.polyhaven.com" + path, headers=UA)
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def download(url, dest):
    if os.path.exists(dest) and os.path.getsize(dest) > 0:
        return False
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=300) as r, open(dest + ".part", "wb") as f:
        while True:
            chunk = r.read(1 << 16)
            if not chunk:
                break
            f.write(chunk)
    os.replace(dest + ".part", dest)
    return True


def main():
    listing = "--list" in sys.argv
    for kind, aid, res, maps in ASSETS:
        files = api("/files/" + aid)
        if kind == "hdri":
            for r in res:
                url = files["hdri"][r]["hdr"]["url"]
                dest = os.path.join(ROOT, "assets", "hdri", f"{aid}_{r}.hdr")
                if listing:
                    print(aid, r, url)
                else:
                    print(("下载 " if download(url, dest) else "已有 "), os.path.relpath(dest, ROOT))
        else:
            if listing:
                print(aid, "可用通道:", ", ".join(sorted(files.keys())))
                continue
            for m in maps:
                if m not in files:
                    print("缺少通道", aid, m, "可用:", sorted(files.keys()))
                    continue
                entry = files[m][res]
                fmt = "jpg" if "jpg" in entry else "png"
                url = entry[fmt]["url"]
                dest = os.path.join(ROOT, "assets", "textures", aid, f"{aid}_{m}_{res}.{fmt}")
                print(("下载 " if download(url, dest) else "已有 "), os.path.relpath(dest, ROOT))


if __name__ == "__main__":
    main()
