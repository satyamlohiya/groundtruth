import { Color, MeshLambertMaterial, MeshStandardMaterial, type IUniform } from 'three';
import { attachFacades, FACADE_GLSL } from './facades';
import { attachTextures, TEX, TEX_BUMP_GLSL, TEX_GLSL } from './textures';

/** Shared uniforms: 0 = day, 1 = night (windows light up, markings glow a bit). */
export const sharedUniforms: { uNight: IUniform<number>; uWet: IUniform<number> } = {
  uNight: { value: 0 },
  /** 0 = dry, 1 = soaked (rain): darker, glossy roads with puddles. */
  uWet: { value: 0 },
};

/**
 * Buildings: vertex colours + procedural facades. Attributes (see buildBuildings):
 *   facade  = (u along wall m, height m, window density (-1 = roof), seed)
 *   facade2 = (style, wall top m, wall material, shopfront flag)
 * Styles: 0 blank, 1 punched windows, 2 curtain wall, 3 ribbon windows, 4 industrial,
 * 10 pitched tile roof, 11 flat roof. Materials: 0 plaster, 1 brick, 2 concrete, 3 stone, 4 metal.
 * Glass gets a fake sky reflection (fresnel) through the emissive channel; lit windows at night via uNight.
 */
export function createBuildingMaterial() {
  const m = new MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0.0 });
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = sharedUniforms.uNight;
    shader.uniforms.uWet = sharedUniforms.uWet;
    attachTextures(shader);
    attachFacades(shader);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute vec4 facade;\nattribute vec4 facade2;\nvarying vec4 vFacade;\nvarying vec4 vFacade2;\nvarying vec3 vBPos;',
      )
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFacade = facade;\nvFacade2 = facade2;\nvBPos = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
${TEX_GLSL}
${FACADE_GLSL}
varying vec4 vFacade;
varying vec4 vFacade2;
varying vec3 vBPos;
uniform float uNight;
uniform float uWet;
float gGlass = 0.0;
float gRefl = 0.0;
float gLit = 0.0;
float gLitTone = 0.0;
float gShopLit = 0.0;
vec3 gShopCol = vec3(1.0, 0.88, 0.68);
// Lit windows: modulated by the facade photo (curtains, glazing bars) on kit facades.
vec3 gWinTex = vec3(1.0);
float gGlassRough = 0.15;
float bHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float bNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(bHash(i), bHash(i + vec2(1.0, 0.0)), f.x), mix(bHash(i + vec2(0.0, 1.0)), bHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
// Anti-aliased box mask: 1 inside half-size hs around 0.
float bBox(vec2 p, vec2 hs, vec2 aa) {
  vec2 d = abs(p) - hs;
  return (1.0 - smoothstep(-aa.x, aa.x, d.x)) * (1.0 - smoothstep(-aa.y, aa.y, d.y));
}
// Anti-aliased thin line mask at distance 0 with half width w.
float bLine(float d, float w, float aa) {
  return 1.0 - smoothstep(w - aa, w + aa, abs(d));
}
// View direction in the wall's frame (x along the wall, y up, z out of it), from screen derivatives.
vec3 gWallView = vec3(0.0, 0.0, 1.0);
/**
 * Interior mapping: the room behind a window, ray-traced into a box (room-local p0 on the glass,
 * size = width x height x depth), so the room shifts with the viewing angle like a real one.
 * Returns the room's colour; id picks wall paint, floor and furniture.
 */
/** Share of a building's windows lit at night: most buildings mostly dark, a few busy ones. */
float bOccupancy(float seed) {
  float r = bHash(vec2(seed, 71.0));
  return 0.1 + 0.32 * r * r;
}
vec3 roomColor(vec2 p0, vec3 size, vec3 v, float id, out float lamp) {
  vec3 d = -v;
  d.z = min(d.z, -0.05);
  vec3 o = vec3(p0, 0.0);
  float tx = d.x > 0.0 ? (size.x - o.x) / d.x : -o.x / min(d.x, -1e-4);
  float ty = d.y > 0.0 ? (size.y - o.y) / d.y : -o.y / min(d.y, -1e-4);
  float tz = -size.z / d.z;
  float t = min(min(tx, ty), tz);
  vec3 h = o + d * t;
  float r1 = bHash(vec2(id, 1.7));
  float r2 = bHash(vec2(id, 3.1));
  vec3 wall = r1 < 0.3 ? vec3(0.78, 0.74, 0.66) : r1 < 0.5 ? vec3(0.66, 0.72, 0.78) : r1 < 0.7 ? vec3(0.8, 0.78, 0.74) : r1 < 0.85 ? vec3(0.7, 0.76, 0.66) : vec3(0.82, 0.7, 0.62);
  vec3 floorC = r2 < 0.5 ? vec3(0.45, 0.3, 0.18) : r2 < 0.8 ? vec3(0.62, 0.6, 0.56) : vec3(0.3, 0.32, 0.36);
  vec3 c;
  if (t == tz) {
    c = wall * 0.85;
    // Furniture against the back wall: a low dark block (sofa / bed / desk), sometimes a picture.
    float fx = abs(h.x - size.x * (0.35 + 0.3 * r2));
    if (h.y < 0.85 && fx < size.x * 0.28) c = mix(vec3(0.16, 0.13, 0.12), vec3(0.32, 0.2, 0.14), r1);
    else if (h.y > 1.3 && h.y < 1.9 && fx < 0.35 && r2 > 0.4) c = vec3(0.25, 0.3, 0.38);
  } else if (t == ty) {
    c = d.y < 0.0 ? floorC : vec3(0.9, 0.9, 0.88);
  } else {
    c = wall * 0.72;
    // A door or a tall cupboard on some side walls.
    if (h.y < 2.1 && abs(h.z + size.z * 0.6) < 0.45 && r2 > 0.55) c = wall * 0.45;
  }
  // Deeper is darker (less daylight reaches the back of a room).
  float depth = -h.z / size.z;
  c *= 1.0 - 0.45 * depth;
  // Ceiling lamp for lit rooms at night: bright near the ceiling middle.
  lamp = 0.35 + 0.65 * smoothstep(size.y * 0.3, size.y, h.y) * (1.0 - 0.6 * depth);
  return c;
}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
{
  float u = vFacade.x;
  float y = vFacade.y;
  float density = vFacade.z;
  float seed = vFacade.w;
  float style = vFacade2.x;
  float H = vFacade2.y;
  float mat = vFacade2.z;
  float shop = vFacade2.w;
  vec3 base = diffuseColor.rgb;
  vec2 aa = max(vec2(fwidth(u), fwidth(y)), vec2(1e-4));
  float px = max(aa.x, aa.y);
  {
    vec3 vp = -vViewPosition;
    vec3 dpx = dFdx(vp);
    vec3 dpy = dFdy(vp);
    float dux = dFdx(u), duy = dFdy(u), dyx = dFdx(y), dyy = dFdy(y);
    float det = dux * dyy - dyx * duy;
    if (abs(det) > 1e-10) {
      vec3 T = normalize((dpx * dyy - dpy * dyx) / det);
      vec3 B = normalize((dpy * dux - dpx * duy) / det);
      vec3 N = normalize(cross(T, B));
      vec3 V = normalize(-vp);
      if (dot(N, V) < 0.0) N = -N;
      gWallView = vec3(dot(V, T), dot(V, B), dot(V, N));
    }
  }
  // 1 = close enough for fine detail (bricks), fades out as features shrink below a few pixels.
  float fine = 1.0 - smoothstep(0.02, 0.06, px);
  float near = 1.0 - smoothstep(0.25, 0.7, px);

  if (uTexReady > 0.5 && style > 10.5) {
    // Textured flat roof (bitumen / gravel), tinted by the building's roof colour.
    gTexLayer = ${TEX.roof_flat}.0;
    gTexUV = vBPos.xz;
    gTexBump = 0.8 * near;
    base = texTint(gTexLayer, gTexUV, base) * (0.92 + 0.12 * bNoise(vBPos.xz * 0.2));
  } else if (uTexReady > 0.5 && style > 9.5) {
    // Textured pitched roof: terracotta for warm roofs, slate for cool ones.
    gTexLayer = base.r > base.b * 1.25 ? ${TEX.roof_terracotta}.0 : ${TEX.roof_slate}.0;
    gTexUV = vec2(u, y * 1.4);
    gTexBump = 1.0 * near;
    base = texTint(gTexLayer, gTexUV, base);
  } else if (style > 10.5) {
    // Flat roof: membrane / gravel with large stains.
    vec2 p = vBPos.xz;
    base *= 0.88 + 0.14 * bNoise(p * 0.35) + 0.06 * bNoise(p * 3.0) * fine;
  } else if (style > 9.5) {
    // Pitched roof tiles: rows follow height (parallel to the eaves).
    float row = y / 0.22;
    float r = floor(row);
    float f = fract(row);
    float col = u / 0.3 + r * 0.5;
    float shade = mix(1.0, 0.7, smoothstep(0.65, 1.0, f));
    shade *= 0.9 + 0.2 * bHash(vec2(floor(col), r) + seed * 31.0);
    // Vertical gaps between tiles.
    shade *= 1.0 - 0.15 * (1.0 - bLine(fract(col) - 0.5, 0.46, 0.03));
    base *= mix(0.95, shade, fine);
    base *= 0.92 + 0.12 * bNoise(vBPos.xz * 0.5);
  } else if (uFacReady > 0.5 && style > 0.5 && style < 3.5 && !(style > 1.5 && style < 2.5 && H > 28.0) && density >= 0.0 && mat < 3.5 && H > 7.5 && H < 45.0) {
    // (Punched or ribbon windows, mid-rise, not a glass tower; short walls too, so a building
    // never mixes kit and procedural faces.)
    // ---- Facade kit (photo bands from tools/facades): ground floor, repeated floors, top ----
    vec4 kit = uFacKits[int(min(floor(bHash(vec2(seed, 41.0)) * uFacKitCount), uFacKitCount - 1.0))];
    float gl = kit.x;
    float uu = u + seed * 23.0;
    // Shops: a different shopfront every 7 m (a row of shops, not one shop repeated), each
    // stretched a little to fill its slot.
    const float SHOP_W = 7.0;
    bool shopRow = shop > 0.5 && uFacShops.y > 0.5;
    if (shopRow) gl = uFacShops.x + min(floor(bHash(vec2(floor(uu / SHOP_W), seed + 43.0)) * uFacShops.y), uFacShops.y - 1.0);
    vec2 gS = uFacSize[int(gl)];
    vec2 mS = uFacSize[int(kit.y)];
    vec2 tS = uFacSize[int(kit.z)];
    // Shopfronts are a standard 4.2 m tall; residential ground floors keep their own proportion.
    float Gh = shop > 0.5 ? 4.2 : gS.y;
    float Gw = shopRow ? SHOP_W : gS.x * Gh / gS.y;
    float Th = H > Gh + mS.y + tS.y ? tS.y : 0.0;
    float span = max(H - Gh - Th, 0.01);
    float floors = max(1.0, floor(span / mS.y + 0.5));
    float Fh = span / floors;
    vec4 t;
    float fl = 0.0;
    float isGround = 0.0;
    float isTop = 0.0;
    if (y < Gh) {
      t = facSample(gl, vec2(uu / Gw, y / Gh));
      isGround = 1.0;
    } else if (y > H - Th) {
      t = facSample(kit.z, vec2(uu / tS.x, (y - (H - Th)) / Th));
      isTop = 1.0;
    } else {
      // Floors stretched a little so a whole number fits between the ground floor and the top.
      t = facSample(kit.y, vec2(uu / mS.x, (y - Gh) / Fh));
      fl = floor((y - Gh) / Fh);
    }
    // Small per-building variation in tone; grime at street level.
    base = t.rgb * (0.9 + 0.16 * bHash(vec2(seed, 45.0)));
    base *= mix(0.8, 1.0, smoothstep(0.0, 1.6, y));
    // Top bands: dark cornices and slate read as "glass" in the mask; never light them up.
    float glass = t.a * (1.0 - isTop * 0.7);
    gGlass = glass;
    gWinTex = t.rgb * 1.3 + 0.05;
    gRefl = 0.4;
    gGlassRough = 0.12;
    // Night: a random third of the windows lit (roughly one id per window bay and floor).
    float winId = floor(uu / 1.7) * 7.0 + fl * 13.0;
    float litHash = bHash(vec2(winId, seed * 9.0));
    gLit = (1.0 - isGround) * (1.0 - isTop) * step(1.0 - bOccupancy(seed), litHash) * glass * (0.3 + 0.7 * fract(litHash * 7.3));
    gLitTone = fract(litHash * 31.7);
    if (shop > 0.5 && isGround > 0.5) {
      float open = step(0.3, bHash(vec2(floor(uu / Gw), seed * 5.0)));
      // The lit interior is the photo itself, brightened (bread, bistro lamps...), not a flat colour.
      gShopLit = glass * open;
      gShopCol = t.rgb * 1.25 + vec3(0.05, 0.035, 0.015);
    }
  } else {
    // ---- Wall material ----
    if (uTexReady > 0.5) {
      // Photo textures (generated locally), tinted by the building's colour so every building differs.
      float warm = step(base.b * 1.15, base.r) * step(0.45, bHash(vec2(seed, 3.0)));
      // Map data rarely says what a wall is made of: red/brown walls are usually brick in reality.
      float pick = bHash(vec2(seed, 5.0));
      bool reddish = base.r > base.g * 1.22 && base.r > base.b * 1.35;
      bool brownish = base.r > base.b * 1.25 && base.g > base.b * 1.08 && !reddish;
      if (mat < 0.5 && reddish && pick < 0.8) mat = 1.0;
      if (mat < 0.5 && brownish && pick < 0.45) mat = 1.0;
      gTexLayer = mat < 0.5 ? (warm > 0.5 ? ${TEX.plaster_warm}.0 : ${TEX.plaster_white}.0)
        : mat < 1.5 ? (base.r > base.g * 1.3 ? ${TEX.brick_red}.0 : ${TEX.brick_yellow}.0)
        : mat < 2.5 ? ${TEX.concrete}.0
        : mat < 3.5 ? ${TEX.stone_blocks}.0
        : ${TEX.metal_cladding}.0;
      gTexUV = vec2(u + seed * 17.0, y);
      gTexBump = (mat > 0.5 && mat < 1.5 ? 0.9 : 0.7) * near;
      base = texTint(gTexLayer, gTexUV, base);
      // Weathering: soft stains and rain streaks so smooth render/concrete doesn't look like paint.
      float streak = bNoise(vec2(u * 1.3, y * 0.08)) * bNoise(vec2(u * 0.4, y * 0.5));
      base *= (0.9 + 0.14 * bNoise(vec2(u, y) * 0.35)) * (1.0 - 0.12 * smoothstep(0.35, 0.8, streak));
    } else if (mat < 0.5) {
      base *= 0.94 + 0.09 * bNoise(vec2(u, y) * 0.6) + 0.03 * bNoise(vec2(u, y) * 6.0) * fine;
    } else if (mat < 1.5) {
      float by = y / 0.075;
      float row = floor(by);
      float bx = u / 0.23 + mod(row, 2.0) * 0.5;
      float mortar = max(smoothstep(0.82, 0.9, fract(by)), smoothstep(0.9, 0.96, fract(bx)));
      vec3 brick = base * (0.82 + 0.3 * bHash(vec2(floor(bx), row) + seed * 7.0));
      vec3 mortarC = vec3(0.66, 0.63, 0.58);
      // Far: weathering patches + faint courses so brick still reads as brick.
      vec3 farBrick = base * (0.9 + 0.14 * bNoise(vec2(u * 0.7, y * 1.6))) * (0.97 + 0.05 * bNoise(vec2(u * 4.0, y * 12.0)));
      base = mix(farBrick, mix(brick, mortarC, mortar * 0.75), fine);
    } else if (mat < 2.5) {
      float hj = 1.0 - smoothstep(0.0, 0.02 + aa.y, abs(fract(y / 3.2 + 0.5) - 0.5) * 3.2);
      float vj = 1.0 - smoothstep(0.0, 0.02 + aa.x, abs(fract(u / 3.6 + 0.5) - 0.5) * 3.6);
      base *= (0.9 + 0.14 * bNoise(vec2(u, y) * 0.5) + 0.05 * bNoise(vec2(u, y) * 4.0) * fine) * (1.0 - 0.18 * max(hj, vj) * near);
    } else if (mat < 3.5) {
      float cy = y / 0.55;
      float cr = floor(cy);
      float cx = u / 1.1 + mod(cr, 2.0) * 0.5;
      float j = max(1.0 - smoothstep(0.0, 0.015 + aa.y, abs(fract(cy + 0.5) - 0.5) * 0.55), 1.0 - smoothstep(0.0, 0.015 + aa.x, abs(fract(cx + 0.5) - 0.5) * 1.1));
      base *= (0.95 + 0.07 * bHash(vec2(floor(cx), cr) + seed) * near) * (1.0 - 0.14 * j * near);
      base *= 0.95 + 0.08 * bNoise(vec2(u, y) * 0.3);
    } else {
      // Corrugated metal cladding.
      base *= 0.9 + 0.1 * mix(0.5, 0.5 + 0.5 * sin(u * 6.2831 / 0.2), fine) + 0.05 * bNoise(vec2(u, y) * 0.5);
    }
    // Grime towards the ground and under ledges.
    base *= mix(0.78, 1.0, smoothstep(0.0, 2.2, y));

    // ---- Openings ----
    float floorH = 3.2;
    float gf = shop > 0.5 ? 4.2 : 0.0;
    float topZone = H - 1.0;
    float yy = y - gf;
    float fy = mod(yy, floorH);
    float fl = floor(yy / floorH);
    vec3 glassC = vec3(0.08, 0.1, 0.12);
    float glass = 0.0;
    float frame = 0.0;
    float sill = 0.0;
    float coverage = 0.0;
    float winId = 0.0;
    vec3 frameC = bHash(vec2(seed * 13.0, 1.0)) < 0.6 ? vec3(0.9, 0.88, 0.83) : base * 0.45;
    bool upper = y > gf + 0.05 && y < topZone && density > 0.0;

    if (style > 0.5 && style < 1.5 && upper) {
      // Punched windows with frames and sills.
      float sp = mix(2.5, 3.6, fract(seed * 7.3));
      float cell = floor(u / sp);
      float cx = (fract(u / sp) - 0.5) * sp;
      float ww = sp * mix(0.3, 0.42, fract(seed * 3.1));
      float wh = mix(1.4, 1.9, fract(seed * 5.7));
      vec2 p = vec2(cx, fy - 0.85 - wh * 0.5);
      vec2 hs = vec2(ww * 0.5, wh * 0.5);
      float present = step(bHash(vec2(cell, fl) + seed * 17.0) * 0.5, density);
      float outer = bBox(p, hs + 0.09, aa) * present;
      glass = bBox(p, hs, aa) * present;
      // Glazing bars on some buildings.
      float bars = bHash(vec2(seed, 4.0)) < 0.45 ? max(bLine(p.x, 0.025, aa.x), bLine(p.y, 0.025, aa.y)) : 0.0;
      frame = max(outer - glass, glass * bars);
      glass *= 1.0 - bars;
      sill = bBox(p - vec2(0.0, -hs.y - 0.14), vec2(hs.x + 0.12, 0.05), aa) * present;
      coverage = present * (ww * wh) / (sp * floorH);
      winId = cell * 7.0 + fl * 13.0;
      glassC = mix(vec3(0.04, 0.05, 0.065), vec3(0.13, 0.15, 0.18), bHash(vec2(cell, fl) + seed));
      // The room behind it (interior mapping), seen through slightly tinted glass.
      float lampK;
      vec3 room = roomColor(vec2(cx + sp * 0.5, fy), vec3(sp, floorH, 4.2), gWallView, cell * 31.0 + fl * 7.0 + seed * 101.0, lampK);
      glassC = mix(glassC, room * 0.42, 0.85 * near);
      gWinTex = room * (0.6 + 1.1 * lampK) * 1.6;
      // Curtains / blinds in some windows.
      float blind = step(0.72, bHash(vec2(cell * 1.3, fl) + seed * 5.0));
      float blindY = step(p.y, hs.y) * step(hs.y - wh * (0.3 + 0.5 * bHash(vec2(cell, fl * 2.0))), p.y);
      glassC = mix(glassC, vec3(0.72, 0.66, 0.55), blind * blindY * 0.85);
      gWinTex = mix(gWinTex, vec3(1.0, 0.85, 0.65), blind * blindY);
      gGlassRough = 0.12;
      gRefl = 0.45;
    } else if (style > 1.5 && style < 2.5 && y > gf + 0.05) {
      // Curtain wall: glass panels, mullions, spandrels at each slab.
      float sp = 1.5;
      float mull = bLine(fract(u / sp + 0.5) - 0.5, 0.035 / sp, aa.x / sp);
      float spandrel = 1.0 - smoothstep(0.55, 0.55 + aa.y, fy);
      float tint = fract(seed * 11.7);
      glassC = tint < 0.3 ? vec3(0.07, 0.14, 0.22) : tint < 0.55 ? vec3(0.06, 0.15, 0.16) : tint < 0.8 ? vec3(0.14, 0.12, 0.1) : vec3(0.06, 0.07, 0.09);
      glassC *= 0.85 + 0.3 * bHash(vec2(floor(u / sp), fl) + seed);
      {
        float lampK;
        float rw = sp * 4.0;
        vec3 office = roomColor(vec2(mod(u, rw), fy), vec3(rw, floorH, 7.0), gWallView, floor(u / rw) * 13.0 + fl * 5.0 + seed * 77.0, lampK);
        glassC = mix(glassC, office * 0.3 + glassC * 0.5, 0.6 * near);
        gWinTex = office * (0.5 + lampK) * 1.5;
      }
      glass = (1.0 - mull) * (1.0 - spandrel) * step(y, H - 0.4);
      frame = max(mull, spandrel) * step(y, H - 0.4);
      frameC = vec3(0.25, 0.27, 0.3);
      coverage = 0.8;
      winId = floor(u / sp) * 3.0 + fl * 17.0;
      gGlassRough = 0.05;
      gRefl = 0.95;
    } else if (style > 2.5 && style < 3.5 && upper) {
      // Ribbon windows.
      float sp = 1.6;
      float band = smoothstep(0.95, 0.95 + aa.y, fy) * (1.0 - smoothstep(2.65, 2.65 + aa.y, fy));
      float mull = bLine(fract(u / sp + 0.5) - 0.5, 0.03 / sp, aa.x / sp);
      glass = band * (1.0 - mull);
      frame = band * mull;
      frameC = vec3(0.22, 0.23, 0.25);
      glassC = mix(vec3(0.05, 0.08, 0.11), vec3(0.09, 0.13, 0.18), fract(seed * 9.1));
      {
        float lampK;
        float rw = 4.8;
        vec3 room = roomColor(vec2(mod(u, rw), fy), vec3(rw, floorH, 5.0), gWallView, floor(u / rw) * 17.0 + fl * 3.0 + seed * 59.0, lampK);
        glassC = mix(glassC, room * 0.38, 0.75 * near);
        gWinTex = room * (0.6 + lampK) * 1.5;
      }
      coverage = 0.5;
      winId = floor(u / sp) * 5.0 + fl * 11.0;
      gGlassRough = 0.08;
      gRefl = 0.7;
    } else if (style > 3.5 && style < 4.5) {
      // Industrial: a strip of high windows and big roller doors.
      float sp = 6.0;
      float cx = (fract(u / sp) - 0.5) * sp;
      if (H > 5.0 && density >= 0.0) {
        glass = bBox(vec2(cx, y - (H - 2.2)), vec2(1.6, 0.5), aa) * step(0.0, density - 0.01);
        coverage = 0.08;
      }
      float dsp = 18.0;
      float dx = (fract(u / dsp + 0.37 * seed) - 0.5) * dsp;
      float door = bBox(vec2(dx, y - 2.1), vec2(2.1, 2.1), aa) * step(0.01, density + 1.0) * step(4.6, H) * step(bHash(vec2(floor(u / dsp), seed)), 0.6);
      vec3 doorC = vec3(0.45, 0.47, 0.5) * (0.85 + 0.15 * step(0.5, fract(y / 0.25)));
      base = mix(base, doorC, door * near + door * (1.0 - near) * 0.5);
      gGlassRough = 0.3;
      gRefl = 0.2;
    }

    // Ground floor
    if (shop > 0.5 && y < gf) {
      float ssp = mix(5.0, 8.0, fract(seed * 4.3));
      float sid = floor(u / ssp);
      float sx = (fract(u / ssp) - 0.5) * ssp;
      float pilaster = 1.0 - bBox(vec2(sx, 0.0), vec2(ssp * 0.5 - 0.35, 10.0), aa);
      float front = bBox(vec2(sx, y - 1.65), vec2(ssp * 0.5 - 0.5, 1.35), aa);
      float fascia = bBox(vec2(sx, y - 3.55), vec2(ssp * 0.5 - 0.25, 0.38), aa);
      float hcol = bHash(vec2(sid, seed * 3.0));
      vec3 sign = hcol < 0.2 ? vec3(0.55, 0.1, 0.1) : hcol < 0.4 ? vec3(0.08, 0.25, 0.18) : hcol < 0.55 ? vec3(0.08, 0.12, 0.3) : hcol < 0.7 ? vec3(0.12, 0.12, 0.12) : hcol < 0.85 ? vec3(0.75, 0.55, 0.15) : vec3(0.85, 0.85, 0.82);
      // Fake lettering on the fascia.
      float letters = step(0.5, bHash(vec2(floor(u / 0.35), sid))) * bBox(vec2(sx, y - 3.55), vec2(ssp * 0.3, 0.14), aa);
      vec3 shopGlass = mix(vec3(0.12, 0.13, 0.13), vec3(0.32, 0.3, 0.26), bHash(vec2(sid, 9.0)));
      base = mix(base, base * 0.85, pilaster * 0.3);
      base = mix(base, sign, fascia * (1.0 - pilaster));
      base = mix(base, mix(sign, vec3(0.95), 0.7), letters * near);
      base = mix(base, shopGlass, front * (1.0 - pilaster));
      gGlass = max(gGlass, front * (1.0 - pilaster));
      // About two thirds of shops are open (lit) at night, at varying brightness.
      float open = step(0.35, bHash(vec2(sid, seed * 5.0))) * (0.5 + 0.5 * bHash(vec2(sid, 2.0)));
      // Interior, not a flat panel: brighter towards the ceiling, shelf bands, darker floor.
      float shelf = 0.75 + 0.25 * step(0.45, fract(y * 2.1 + bHash(vec2(floor(u / 0.9), sid)) * 0.5));
      float interior = (0.25 + 0.75 * smoothstep(0.3, 2.9, y)) * shelf;
      gShopLit = (front * (1.0 - pilaster) * interior + letters * 0.5) * open;
      gShopCol = mix(vec3(1.0, 0.82, 0.58), vec3(0.85, 0.92, 1.0), step(0.6, bHash(vec2(sid, 4.0))));
      gGlassRough = 0.1;
      gRefl = max(gRefl, 0.5);
    } else if (style > 0.5 && style < 1.5 && density > 0.0 && y < 2.4) {
      // Front doors, roughly one per house width: frame, fanlight above, painted door, a step.
      float dsp = 8.0 + 4.0 * bHash(vec2(seed, 11.0));
      float cell = floor(u / dsp + seed);
      float dx = (fract(u / dsp + seed) - 0.5) * dsp + (bHash(vec2(cell, seed)) - 0.5) * 2.0;
      float has = step(bHash(vec2(cell, seed * 3.0)), 0.92);
      float doorFrame = bBox(vec2(dx, y - 1.42), vec2(0.78, 1.42), aa) * has;
      float door = bBox(vec2(dx, y - 1.1), vec2(0.58, 1.1), aa) * has;
      float fan = bBox(vec2(dx, y - 2.5), vec2(0.58, 0.22), aa) * has;
      float panel = (1.0 - bLine(fract((y - 0.15) / 0.55) - 0.5, 0.42, 0.03)) * door;
      float step0 = bBox(vec2(dx, y - 0.06), vec2(0.95, 0.06), aa) * has;
      float pick = bHash(vec2(cell, seed * 5.0));
      vec3 doorC = pick < 0.3 ? vec3(0.03, 0.03, 0.035) : pick < 0.45 ? vec3(0.35, 0.04, 0.04) : pick < 0.6 ? vec3(0.04, 0.09, 0.22)
        : pick < 0.72 ? vec3(0.04, 0.17, 0.09) : pick < 0.85 ? vec3(0.8, 0.8, 0.78) : vec3(0.28, 0.15, 0.07);
      float vis = max(near, 0.6);
      base = mix(base, vec3(0.86, 0.85, 0.82), doorFrame * vis);
      base = mix(base, doorC * (0.85 + 0.15 * panel), door * vis);
      base = mix(base, vec3(0.07, 0.09, 0.11), fan * vis);
      base = mix(base, vec3(0.62, 0.6, 0.57), step0 * vis);
      glass *= 1.0 - doorFrame;
      frame *= 1.0 - doorFrame;
      gGlass = max(gGlass, fan * 0.8);
    }

    // Cornice / top band.
    if (style < 1.5 || style > 2.5) {
      float ledge = bBox(vec2(0.0, y - (H - 0.95)), vec2(1.0, 0.12), aa);
      float slab = style > 0.5 && style < 1.5 && density > 0.0 && H > 7.0 ? bBox(vec2(0.0, fy - 0.04), vec2(1.0, 0.06), aa) * step(gf + 2.0, y) * step(y, topZone) * 0.5 : 0.0;
      base = mix(base, base * 1.12 + 0.03, max(ledge, slab) * near);
      base *= 1.0 - 0.22 * bBox(vec2(0.0, y - (H - 1.1)), vec2(1.0, 0.04), aa) * near;
    }

    // Compose openings (detailed when near, averaged tone when far).
    vec3 detailed = base;
    detailed = mix(detailed, frameC, frame);
    detailed = mix(detailed, vec3(0.78, 0.75, 0.7), sill * 0.9);
    detailed = mix(detailed, glassC, glass);
    vec3 averaged = mix(base, glassC * 1.1, coverage * (style > 1.5 && style < 2.5 ? 1.0 : 0.9));
    float k = style > 1.5 && style < 2.5 ? 1.0 - smoothstep(0.5, 1.2, px) : near;
    base = mix(averaged, detailed, k);
    gGlass = max(gGlass, mix(coverage, glass, k));
    float litHash = bHash(vec2(winId, seed * 9.0));
    float occ = bOccupancy(seed);
    if (style > 1.5 && style < 2.5) {
      // Office towers light up in blocks: whole floor sections on (late workers, cleaners), the rest dark.
      float sect = bHash(vec2(floor(u / 9.0) + fl * 3.0, seed * 4.0));
      float floorOn = step(1.0 - occ * 0.9, bHash(vec2(fl, seed * 13.0)));
      litHash = max(floorOn * step(0.25, sect), step(0.93, litHash));
    } else {
      litHash = step(1.0 - occ, litHash) * (0.999);
    }
    float lit1 = bHash(vec2(winId * 1.7, seed * 3.0));
    gLit = step(0.5, litHash) * mix(coverage, glass, k) * (0.3 + 0.7 * lit1);
    gLitTone = fract(lit1 * 23.1 + seed);
  }
  diffuseColor.rgb = base;
}`,
      )
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\ngTexBump *= 1.0 - gGlass;\n${TEX_BUMP_GLSL}`)
      .replace(
        '#include <roughnessmap_fragment>',
        '#include <roughnessmap_fragment>\n// Brick, render and stone are matte; only glass is glossy.\nroughnessFactor = mix(max(roughnessFactor, 0.96), gGlassRough, gGlass);\n// Rain: soaked walls go darker and pick up a sheen (wettest near the ground, where splashback runs).\nif (uWet > 0.001) {\n  float soak = uWet * (1.0 - gGlass) * mix(0.75, 1.0, smoothstep(6.0, 0.0, vBPos.y));\n  diffuseColor.rgb *= 1.0 - 0.24 * soak;\n  roughnessFactor = mix(roughnessFactor, 0.55, soak);\n  roughnessFactor = mix(roughnessFactor, gGlassRough * 0.6, uWet * gGlass);\n}',
      )
      .replace(
        '#include <metalnessmap_fragment>',
        '#include <metalnessmap_fragment>\nmetalnessFactor = mix(metalnessFactor, 0.25, gGlass);',
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
{
  // Fake sky reflection on glass (works without an environment map).
  vec3 vdir = normalize(vViewPosition);
  float fres = pow(1.0 - clamp(dot(normal, vdir), 0.0, 1.0), 3.0);
  // Night glass mirrors the city's orange-grey sky glow, not black.
  vec3 skyC = mix(vec3(0.42, 0.55, 0.72), vec3(0.075, 0.065, 0.075), uNight);
  totalEmissiveRadiance += skyC * (0.02 + 0.3 * fres) * gGlass * gRefl;
  // Light colours vary like real ones: warm bulbs, neutral, cool LED offices, the odd blue TV glow.
  vec3 litC = gLitTone < 0.45 ? vec3(1.0, 0.68, 0.38) : gLitTone < 0.72 ? vec3(1.0, 0.84, 0.64) : gLitTone < 0.94 ? vec3(0.8, 0.88, 1.0) : vec3(0.45, 0.58, 1.0) * 0.6;
  totalEmissiveRadiance += litC * gWinTex * gLit * uNight * 0.5;
  // Street lamps wash the lower facades in warm light (fading up the wall); a faint cool skyglow above.
  float wall = (1.0 - gGlass) * uNight * step(vFacade2.x, 9.5);
  totalEmissiveRadiance += diffuseColor.rgb * wall * (vec3(1.0, 0.66, 0.36) * 0.34 * exp(-vFacade.y / 4.5) + vec3(0.05, 0.055, 0.07));
  totalEmissiveRadiance += gShopCol * gShopLit * uNight * 0.38;
}`,
      );
  };
  m.customProgramCacheKey = () => 'building-tex-v15';
  return m;
}

/**
 * Roads: `lane` attribute = (across, along, half width, code). code = surface + 10*lanes + 100*oneway.
 * Draws asphalt with centre / lane / edge markings, sidewalks with kerbs and paving joints,
 * rail with sleepers.
 */
export function createRoadMaterial() {
  const m = new MeshStandardMaterial({ color: new Color('#ffffff'), roughness: 0.92, metalness: 0 });
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = sharedUniforms.uNight;
    shader.uniforms.uWet = sharedUniforms.uWet;
    attachTextures(shader);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 lane;\nattribute float clear;\nvarying vec4 vLane;\nvarying float vClear;\nvarying vec2 vRoadXZ;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLane = lane;\nvClear = clear;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvRoadXZ = (modelMatrix * vec4(transformed, 1.0)).xz;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
${TEX_GLSL}
varying vec4 vLane;
varying float vClear;
varying vec2 vRoadXZ;
uniform float uNight;
uniform float uWet;
float gMark = 0.0;
float gWetRough = 1.0;
float vnoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  float a = fract(sin(dot(i, vec2(12.9898, 78.233))) * 43758.5453);
  float b = fract(sin(dot(i + vec2(1.0, 0.0), vec2(12.9898, 78.233))) * 43758.5453);
  float c = fract(sin(dot(i + vec2(0.0, 1.0), vec2(12.9898, 78.233))) * 43758.5453);
  float d = fract(sin(dot(i + vec2(1.0, 1.0), vec2(12.9898, 78.233))) * 43758.5453);
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
float lineMask(float x, float centre, float halfW, float aa) {
  return 1.0 - smoothstep(halfW - aa, halfW + aa, abs(x - centre));
}
float noise2(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
{
  float across = vLane.x;
  float along = vLane.y;
  float hw = vLane.z;
  float code = vLane.w;
  float surface = mod(code, 10.0);
  float lanes = mod(floor(code / 10.0), 10.0);
  float oneway = step(100.0, code);
  float aa = max(fwidth(across), 0.02);
  // Surfaces are textured in world space, so pieces, junctions and end caps join seamlessly.
  vec2 wuv = vRoadXZ;
  float grain = noise2(floor(wuv * 6.0)) * 0.05;
  vec3 c;
  if (surface < 0.5 || surface > 4.5) {
    c = vec3(0.23, 0.235, 0.245) + grain;
    if (uTexReady > 0.5) {
      gTexLayer = ${TEX.asphalt}.0;
      gTexUV = wuv;
      gTexBump = 0.7;
      c = texTint(gTexLayer, gTexUV, vec3(0.2, 0.205, 0.215));
    }
    if (surface < 0.5) {
      // Things set into the asphalt (away from junctions): iron manhole covers in the lanes, storm
      // drain grates at the kerbs, and oil stains along the lane centres where cars actually drive.
      float away = smoothstep(4.0, 7.0, vClear);
      float mid = lanes >= 2.0 ? hw * 0.5 : 0.0;
      float cellM = floor(along / 38.0);
      float hM = noise2(vec2(cellM, floor(hw * 10.0) + 7.0));
      vec2 dm = vec2(along - (cellM + 0.3 + 0.4 * hM) * 38.0, across - (hM > 0.5 ? mid : -mid));
      float rM = length(dm);
      float cover = (1.0 - smoothstep(0.33, 0.35, rM)) * away;
      float rim = cover * smoothstep(0.27, 0.29, rM);
      float gridM = max(lineMask(fract(dm.x * 5.0), 0.5, 0.08, 0.04), lineMask(fract(dm.y * 5.0), 0.5, 0.08, 0.04));
      c = mix(c, vec3(0.14, 0.135, 0.13) * (0.8 + 0.35 * gridM) + 0.06 * rim, cover);
      float cellD = floor(along / 30.0 + 0.5);
      float da = along - cellD * 30.0;
      float dc = abs(across) - (hw - 0.3);
      float drain = (1.0 - smoothstep(0.42, 0.45, abs(da))) * (1.0 - smoothstep(0.16, 0.19, abs(dc))) * away * step(2.6, hw);
      float slat = lineMask(fract(da * 7.0), 0.5, 0.22, 0.05);
      c = mix(c, mix(vec3(0.05), vec3(0.2, 0.19, 0.18), slat), drain);
      float laneD = lanes >= 2.0 ? abs(abs(across) - mid) : abs(across);
      float wheelPath = 1.0 - smoothstep(0.25, 0.7, laneD);
      float stain = smoothstep(0.58, 0.82, vnoise(wuv * 0.45) * 0.7 + vnoise(wuv * 1.7) * 0.3) * wheelPath;
      c *= 1.0 - 0.2 * stain * (1.0 - cover);
      vec3 white = vec3(0.92);
      vec3 yellow = vec3(0.95, 0.75, 0.2);
      float dash = step(0.5, fract(along / 6.0));
      float m = 0.0;
      // Yellow centre line kept apart: lane dividers and edge lines stay white.
      float my = 0.0;
      if (oneway < 0.5 && lanes >= 2.0) {
        // Centre line: solid double yellow on wide roads, dashed white otherwise.
        if (lanes >= 4.0) my = max(lineMask(across, 0.18, 0.07, aa), lineMask(across, -0.18, 0.07, aa));
        else { m = lineMask(across, 0.0, 0.08, aa) * dash; }
        float perSide = floor(lanes / 2.0);
        for (float i = 1.0; i < 4.0; i++) {
          if (i >= perSide) break;
          float off = hw * i / perSide;
          m = max(m, (lineMask(across, off, 0.07, aa) + lineMask(across, -off, 0.07, aa)) * dash);
        }
      } else if (oneway > 0.5 && lanes >= 2.0) {
        for (float i = 1.0; i < 8.0; i++) {
          if (i >= lanes) break;
          float off = -hw + 2.0 * hw * i / lanes;
          m = max(m, lineMask(across, off, 0.07, aa) * dash);
        }
      }
      if (hw > 2.6) m = max(m, lineMask(abs(across), hw - 0.35, 0.07, aa));
      // No lane/edge lines inside junctions (they'd be drawn across the crossing road).
      float clear = smoothstep(5.0, 8.0, vClear);
      m *= clear;
      my *= clear;
      gMark = max(m, my);
      c = mix(c, white, m * 0.9);
      c = mix(c, yellow, my * 0.9);
    }
  } else if (surface < 1.5) {
    // Sidewalk: paving with joints, kerb at the outer edge of the carriageway.
    float joint = max(lineMask(fract(along / 1.5), 0.0, 0.02, 0.01), lineMask(fract(along / 1.5), 1.0, 0.02, 0.01));
    c = vec3(0.62, 0.6, 0.57) + grain - joint * 0.08;
    if (uTexReady > 0.5) {
      gTexLayer = ${TEX.sidewalk}.0;
      gTexUV = wuv;
      gTexBump = 0.9;
      c = texTint(gTexLayer, gTexUV, vec3(0.56, 0.55, 0.52));
    }
  } else if (surface < 2.5) {
    c = vec3(0.7, 0.66, 0.58) + grain;
    if (uTexReady > 0.5) {
      gTexLayer = ${TEX.cobbles}.0;
      gTexUV = wuv;
      gTexBump = 1.0;
      c = texTint(gTexLayer, gTexUV, vec3(0.6, 0.57, 0.52));
    }
  } else if (surface < 3.5) {
    float sleeper = step(0.55, fract(along / 0.65));
    float railL = lineMask(across, -0.72, 0.05, aa);
    float railR = lineMask(across, 0.72, 0.05, aa);
    c = mix(vec3(0.38, 0.35, 0.32) + grain, vec3(0.3, 0.22, 0.16), sleeper * step(abs(across), 1.2));
    c = mix(c, vec3(0.65, 0.65, 0.68), max(railL, railR));
  } else {
    c = vec3(0.55, 0.47, 0.36) + grain;
    if (uTexReady > 0.5) {
      gTexLayer = ${TEX.dirt}.0;
      gTexUV = wuv;
      gTexBump = 1.0;
      c = texTint(gTexLayer, gTexUV, vec3(0.5, 0.42, 0.32));
    }
  }
  // Rain: darker, glossy surface with puddles (still water is near-mirror).
  if (uWet > 0.001) {
    float puddle = smoothstep(0.62, 0.72, vnoise(wuv * 0.35) * 0.7 + vnoise(wuv * 1.3) * 0.3);
    puddle *= step(surface, 0.5) + step(4.5, surface);
    c *= mix(1.0, 0.62, uWet);
    c = mix(c, c * 0.55, puddle * uWet);
    gWetRough = mix(1.0, mix(0.28, 0.04, puddle), uWet);
  }
  diffuseColor.rgb = c;
}`,
      )
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\ngTexBump *= 1.0 - gMark;\n${TEX_BUMP_GLSL}`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = min(roughnessFactor, gWetRough);')
      .replace(
        '#include <emissivemap_fragment>',
        '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vec3(0.25) * gMark * uNight;',
      );
  };
  m.customProgramCacheKey = () => 'road-tex-v5';
  return m;
}

/**
 * Far-away buildings (see buildLodBuildings): vertex colour, Lambert lighting (much cheaper than the
 * facade shader), and at night a scatter of lit windows so distant blocks aren't black boxes.
 */
export function createLodBuildingMaterial() {
  const m = new MeshLambertMaterial({ vertexColors: true });
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = sharedUniforms.uNight;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vLodPos;\nvarying float vLodWall;')
      .replace(
        '#include <worldpos_vertex>',
        '#include <worldpos_vertex>\nvLodPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvLodWall = 1.0 - abs(normal.y);',
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uNight;\nvarying vec3 vLodPos;\nvarying float vLodWall;')
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
if (uNight > 0.01 && vLodWall > 0.5) {
  vec2 g = vec2((vLodPos.x + vLodPos.z) / 3.0, vLodPos.y / 3.3);
  vec2 cell = floor(g);
  float h = fract(sin(dot(cell, vec2(12.9898, 78.233))) * 43758.5453);
  float bld = fract(sin(dot(floor(cell / vec2(12.0, 40.0)), vec2(39.3, 11.7))) * 24634.63);
  float lit = step(0.9 - 0.25 * bld * bld, h);
  // Window-shaped, not whole cells (dark mullions and slabs between).
  vec2 f = abs(fract(g) - 0.5);
  float win = step(f.x, 0.36) * step(f.y, 0.3);
  float tone = fract(h * 17.3);
  vec3 c = tone < 0.5 ? vec3(1.0, 0.7, 0.42) : tone < 0.8 ? vec3(1.0, 0.86, 0.66) : vec3(0.8, 0.88, 1.0);
  totalEmissiveRadiance += c * lit * win * (0.3 + 0.5 * fract(h * 7.1)) * uNight * 0.7;
}`,
      );
  };
  m.customProgramCacheKey = () => 'lod-building-v2';
  return m;
}

