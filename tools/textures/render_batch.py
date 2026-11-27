"""Render many icons with one model load (the mflux CLI reloads ~6 GB for every image).

usage: <mflux's python> render_batch.py <jobs.json>
jobs.json: {"model": "...", "steps": 8, "size": 512, "jobs": [{"prompt": "...", "seed": 11, "out": "a.png"}, ...]}

Runs inside mflux's own environment (the interpreter of the installed
`mflux-generate-z-image-turbo`), reusing its argument parser for defaults and its
loader, so it behaves exactly like the CLI. Prints one line per image as it goes.
"""
import json
import os
import sys
import time

import mlx.core as mx

from mflux.models.z_image.cli.z_image_turbo_generate import ZImageTurboCommand, build_parser


def main() -> None:
    spec = json.load(open(sys.argv[1]))
    jobs = spec["jobs"]
    size = str(spec.get("size", 512))
    base = ["--model", spec["model"], "--steps", str(spec.get("steps", 8)), "--width", size, "--height", size, "--prompt", "-", "--seed", "0"]
    # mflux's parser reads sys.argv itself (its parse_args takes no list).
    sys.argv = ["mflux-generate-z-image-turbo", *base]
    args = build_parser().parse_args()

    t = time.perf_counter()
    model = ZImageTurboCommand.load(args)
    print(f"model loaded in {time.perf_counter() - t:.1f}s", flush=True)

    for i, job in enumerate(jobs, 1):
        t = time.perf_counter()
        os.makedirs(os.path.dirname(job["out"]) or ".", exist_ok=True)
        # mflux won't overwrite: it would save <name>_1.png and the old render would be traced.
        if os.path.exists(job["out"]):
            os.remove(job["out"])
        image = ZImageTurboCommand.generate(model, args, int(job["seed"]), job["prompt"])
        image.save(path=job["out"], export_json_metadata=False)
        # MLX keeps freed GPU buffers cached; without clearing it every image gets slower
        # (11 s -> 40 s over a handful of renders) as memory fills up.
        cached = mx.get_cache_memory() / 2**30
        mx.clear_cache()
        print(f"[{i}/{len(jobs)}] {job['out']} ({time.perf_counter() - t:.1f}s, freed {cached:.1f} GB cache)", flush=True)


if __name__ == "__main__":
    main()
