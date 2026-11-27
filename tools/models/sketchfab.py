"""Find and download free (CC0 / CC BY) Sketchfab models for tools/models/convert.py.

  python3 tools/models/sketchfab.py search "street lamp" [max_faces]      # top CC0 / CC BY downloadable hits
  python3 tools/models/sketchfab.py thumbs <out_dir> <uid> [uid ...]       # thumbnails to compare candidates
  python3 tools/models/sketchfab.py download <dir> <name>=<uid> [...]      # -> <dir>/<name>.glb|.zip + sources.json

Downloading needs your Sketchfab API token (sketchfab.com -> Settings -> Password & API) in
~/.config/sketchfab-token. Search and thumbnails don't. sources.json keeps the title, author and
licence of every download: copy them into apps/web/public/models/CREDITS.md and the in-game
Credits dialog (hud.tsx), which CC BY requires.
"""
import json
import os
import sys
import urllib.parse
import urllib.request

API = "https://api.sketchfab.com/v3"
UA = {"User-Agent": "groundtruth-models"}


def get(url, token=None):
    headers = dict(UA)
    if token:
        headers["Authorization"] = f"Token {token}"
    return urllib.request.urlopen(urllib.request.Request(url, headers=headers))


def search(q, max_faces="30000"):
    hits = []
    for lic in ("cc0", "by"):
        params = dict(type="models", q=q, downloadable="true", license=lic, max_face_count=max_faces, sort_by="-likeCount", count="12")
        data = json.load(get(f"{API}/search?" + urllib.parse.urlencode(params)))
        for r in data["results"]:
            hits.append((r["likeCount"], lic, r["faceCount"], r["uid"], r["name"][:50], r["user"]["username"]))
    for h in sorted(hits, reverse=True)[:14]:
        print(*h, sep=" | ")


def thumbs(out, uids):
    os.makedirs(out, exist_ok=True)
    for uid in uids:
        d = json.load(get(f"{API}/models/{uid}"))
        img = sorted(d["thumbnails"]["images"], key=lambda i: abs(i["width"] - 400))[0]
        open(os.path.join(out, uid[:8] + ".jpg"), "wb").write(get(img["url"]).read())
        print(uid[:8], d["name"], d["license"]["label"], d["faceCount"], "faces")


def download(out, pairs):
    token = open(os.path.expanduser("~/.config/sketchfab-token")).read().strip()
    os.makedirs(out, exist_ok=True)
    meta_path = os.path.join(out, "sources.json")
    meta = json.load(open(meta_path)) if os.path.exists(meta_path) else {}
    for pair in pairs:
        name, uid = pair.split("=")
        info = json.load(get(f"{API}/models/{uid}"))
        dl = json.load(get(f"{API}/models/{uid}/download", token))
        kind = "glb" if "glb" in dl else "gltf"
        data = get(dl[kind]["url"]).read()
        open(os.path.join(out, name + (".glb" if kind == "glb" else ".zip")), "wb").write(data)
        meta[name] = dict(uid=uid, name=info["name"], url=info["viewerUrl"], author=info["user"]["displayName"],
                          author_url=info["user"]["profileUrl"], license=info["license"]["label"])
        print(name, kind, len(data) // 1024, "KB", info["license"]["label"], info["user"]["displayName"])
    json.dump(meta, open(meta_path, "w"), indent=2)


if __name__ == "__main__":
    cmd, *args = sys.argv[1:] or ["help"]
    if cmd == "search":
        search(*args)
    elif cmd == "thumbs":
        thumbs(args[0], args[1:])
    elif cmd == "download":
        download(args[0], args[1:])
    else:
        print(__doc__)
