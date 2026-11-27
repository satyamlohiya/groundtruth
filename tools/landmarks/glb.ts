/** Minimal GLB reader: every mesh vertex position in scene space (node transforms applied). */
import { readFileSync } from 'node:fs';

type M4 = number[]; // column-major, like glTF

const IDENTITY: M4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function mul(a: M4, b: M4): M4 {
  const r = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++)
    for (let row = 0; row < 4; row++) for (let k = 0; k < 4; k++) r[c * 4 + row] += a[k * 4 + row] * b[c * 4 + k];
  return r;
}

function trs(t = [0, 0, 0], q = [0, 0, 0, 1], s = [1, 1, 1]): M4 {
  const [x, y, z, w] = q;
  return [
    (1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y + z * w) * s[0], 2 * (x * z - y * w) * s[0], 0,
    2 * (x * y - z * w) * s[1], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z + x * w) * s[1], 0,
    2 * (x * z + y * w) * s[2], 2 * (y * z - x * w) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0,
    t[0], t[1], t[2], 1,
  ];
}

interface Gltf {
  scene?: number;
  scenes: { nodes: number[] }[];
  nodes: { mesh?: number; children?: number[]; matrix?: M4; translation?: number[]; rotation?: number[]; scale?: number[] }[];
  meshes: { primitives: { attributes: { POSITION?: number } }[] }[];
  accessors: { bufferView?: number; byteOffset?: number; componentType: number; count: number; type: string }[];
  bufferViews: { byteOffset?: number; byteLength: number; byteStride?: number }[];
}

export function readPositions(path: string): Float64Array {
  const buf = readFileSync(path);
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error(`${path}: not a GLB file`);
  const jsonLen = buf.readUInt32LE(12);
  const gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8')) as Gltf;
  const binStart = 20 + jsonLen + 8;
  const out: number[] = [];
  const visit = (n: number, parent: M4) => {
    const node = gltf.nodes[n];
    const m = mul(parent, node.matrix ?? trs(node.translation, node.rotation, node.scale));
    if (node.mesh !== undefined) {
      for (const prim of gltf.meshes[node.mesh].primitives) {
        const ai = prim.attributes.POSITION;
        if (ai === undefined) continue;
        const acc = gltf.accessors[ai];
        if (acc.componentType !== 5126 || acc.type !== 'VEC3' || acc.bufferView === undefined)
          throw new Error(`${path}: positions must be plain float VEC3 (quantized/compressed GLBs aren't supported)`);
        const bv = gltf.bufferViews[acc.bufferView];
        const stride = bv.byteStride ?? 12;
        const base = binStart + (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
        for (let i = 0; i < acc.count; i++) {
          const o = base + i * stride;
          const x = buf.readFloatLE(o);
          const y = buf.readFloatLE(o + 4);
          const z = buf.readFloatLE(o + 8);
          out.push(m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]);
        }
      }
    }
    for (const c of node.children ?? []) visit(c, m);
  };
  for (const n of gltf.scenes[gltf.scene ?? 0].nodes) visit(n, IDENTITY);
  return Float64Array.from(out);
}
