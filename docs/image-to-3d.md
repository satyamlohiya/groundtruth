# Image to 3D model (optional, local)

Image-to-3D models turn one photo of an object into a textured `.glb`. That's handy for one-off props
or local details (a kiosk, a statue, a regional bench) that Sketchfab doesn't have. The output goes
through the normal pipeline in [models.md](models.md).

It's not part of the repo or the build: it's a separate local tool.

## Which model

| Model | Runs on a Mac? | Notes |
|---|---|---|
| **Stable Fast 3D** (Stability AI) | Yes (experimental Apple Silicon support) | Textured, UV-unwrapped GLB in seconds. Community licence: free under $1M yearly revenue. **Set up locally, see below.** |
| TripoSR | Yes | Older, coarser, vertex colours only. MIT. |
| Hunyuan3D 2.x (Tencent) | Shape only (texturing needs CUDA) | Licence excludes the EU, UK and South Korea. |
| TRELLIS / TRELLIS.2 (Microsoft) | No (CUDA libraries) | Best open quality; use a Hugging Face Space instead. |
| Meshy, Tripo, Rodin, CSM | Browser / API | Hosted, most polished; check their terms on commercial use. |

**Recommended:** for best quality and no load on your machine, use a hosted demo (TRELLIS or Stable
Fast 3D on Hugging Face Spaces) and download the GLB. Use the local setup for quick experiments.

## Local Stable Fast 3D setup (macOS, Apple Silicon)

Installed at `~/Code/stable-fast-3d` (outside this repo):

```bash
git clone --depth 1 https://github.com/Stability-AI/stable-fast-3d.git ~/Code/stable-fast-3d
cd ~/Code/stable-fast-3d
brew install libomp                                   # OpenMP for the UV unwrapper
uv venv --python 3.11 .venv                           # pinned deps don't support newer Python
uv pip install --python .venv/bin/python torch torchvision "setuptools==69.5.1" wheel
O=/opt/homebrew/opt/libomp
CPPFLAGS="-I$O/include" CFLAGS="-I$O/include" CXXFLAGS="-I$O/include" LDFLAGS="-L$O/lib -Wl,-rpath,$O/lib" \
  uv pip install --python .venv/bin/python --no-build-isolation -r requirements.txt
```

The weights are gated: accept the licence at https://huggingface.co/stabilityai/stable-fast-3d and
log in with a read token (`.venv/bin/huggingface-cli login`). The first run downloads ~4 GB into
`~/.cache/huggingface`.

`make3d.sh` in that folder wraps `run.py` (background removal, remesh to ~15k vertices):

```bash
~/Code/stable-fast-3d/make3d.sh photo.png --device cpu   # -> ~/Code/stable-fast-3d/output/0/mesh.glb
```

> **Memory warning.** On the default Apple Silicon GPU backend (MPS) it used up a 24 GB Mac's memory
> and froze it. Stability recommends CPU below 32 GB of memory: always pass `--device cpu` on such
> machines, run one image at a time, and close the game first. If it hangs:
> `pkill -9 -f "stable-fast-3d/.venv/bin/python run.py"`.

To remove it: `rm -rf ~/Code/stable-fast-3d ~/.cache/huggingface/hub/models--stabilityai--stable-fast-3d`.

## Photos that work

- One object, fully in frame, seen from a 3/4 angle, on a plain background.
- Thin parts (poles, railings) and the side you can't see come out lumpy or guessed.
- Cars come out as one fused mesh (no separate wheels): prefer Sketchfab car models.
- Only use photos you took or are allowed to use; a branded product or someone else's photo carries
  the same rights questions as the photo itself.

## Into the game

Copy `output/0/mesh.glb` to `assets/incoming/props/<kind>.glb` (or `trees/`, `landmarks/`) and
convert it as in [models.md](models.md). Credit yourself (or the tool's licence terms) in CREDITS.md.
