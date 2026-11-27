/**
 * Traffic sign faces for Mapillary sign classes (`regulatory--maximum-speed-limit-30--g1` ...):
 * `signFace` maps a class to one of a small set of drawable faces, `drawSignFace` paints it on a
 * canvas (transparent outside the plate, so the plate shape comes from the alpha).
 */

/** Countries with North-American style signs (rectangular speed limits, yellow diamond warnings). */
const US_STYLE = new Set(['US', 'CA', 'MX', 'PR', 'PH', 'LR']);
/** Yellow diamond warnings, but European-style speed limits. */
const DIAMOND_WARN = new Set([
  'AU',
  'NZ',
  'JP',
  'TH',
  'MY',
  'ID',
  'CO',
  'AR',
  'CL',
  'BR',
  'PE',
  'IE',
]);

/** Face key for a Mapillary sign class, or null when we don't draw it. */
export function signFace(value: string, country?: string): string | null {
  const [category = '', name = ''] = value.split('--');
  const us = !!country && US_STYLE.has(country);
  const diamond = us || (!!country && DIAMOND_WARN.has(country));
  if (category === 'regulatory') {
    const speed = /maximum-speed-limit-(\d+)/.exec(name);
    if (speed) return `${us ? 'us-speed' : 'speed'}-${speed[1]}`;
    if (name === 'stop' || name.startsWith('stop-')) return 'stop';
    if (name === 'yield' || name.startsWith('yield')) return us ? 'us-yield' : 'yield';
    if (name === 'no-entry') return 'no-entry';
    if (name === 'no-parking' || name.startsWith('no-parking')) return 'no-parking';
    if (name === 'no-stopping' || name.startsWith('no-stopping')) return 'no-stopping';
    if (name === 'no-left-turn') return 'no-left';
    if (name === 'no-right-turn') return 'no-right';
    if (name === 'no-u-turn') return 'no-u';
    if (name === 'no-straight-through') return 'no-straight';
    if (name.startsWith('no-')) return 'prohibited';
    if (name.startsWith('one-way-left')) return 'oneway-left';
    if (name.startsWith('one-way-right')) return 'oneway-right';
    if (name.startsWith('one-way')) return 'oneway-straight';
    if (name.startsWith('turn-left') || name === 'go-straight-or-turn-left') return 'arrow-left';
    if (name.startsWith('turn-right') || name === 'go-straight-or-turn-right') return 'arrow-right';
    if (name === 'go-straight') return 'arrow-straight';
    if (name === 'keep-left') return 'keep-left';
    if (name === 'keep-right') return 'keep-right';
    if (name.includes('bicycle')) return 'bicycles';
    if (name.includes('pedestrian')) return 'pedestrians';
    if (name.includes('roundabout')) return 'roundabout';
    return null;
  }
  if (category === 'warning') {
    if (name.includes('pedestrian')) return diamond ? 'dwarn-ped' : 'warn-ped';
    if (name.includes('children') || name.includes('school'))
      return diamond ? 'dwarn-kids' : 'warn-kids';
    if (name.includes('traffic-signals')) return diamond ? 'dwarn-signals' : 'warn-signals';
    return diamond ? 'dwarn' : 'warn';
  }
  if (category === 'information') {
    if (name.includes('parking')) return 'info-parking';
    if (name.includes('pedestrians-crossing')) return 'info-crossing';
    return null;
  }
  return null;
}

/** Plate size in metres [width, height] for a face. */
export function faceSize(face: string): [number, number] {
  if (face.startsWith('us-speed')) return [0.6, 0.76];
  if (face === 'oneway-left' || face === 'oneway-right') return [0.8, 0.27];
  if (face.startsWith('dwarn')) return [0.75, 0.75];
  if (face.startsWith('warn') || face === 'yield' || face === 'us-yield') return [0.75, 0.66];
  return [0.62, 0.62];
}

const RED = '#c8102e';
const BLUE = '#1f5fbf';
const YELLOW = '#f6c400';
const INK = '#1a1a1a';

/** Paint a face into a canvas (square, `S` px). Plate shape = drawn alpha. */
export function drawSignFace(face: string, S = 128): HTMLCanvasElement {
  const cv = document.createElement('canvas');
  const [w, h] = faceSize(face);
  // Keep the canvas aspect equal to the plate's, at most S on the long side.
  cv.width = Math.round(w >= h ? S : (S * w) / h);
  cv.height = Math.round(h >= w ? S : (S * h) / w);
  const g = cv.getContext('2d')!;
  const W = cv.width;
  const H = cv.height;
  const cx = W / 2;
  const cy = H / 2;
  const r = Math.min(W, H) / 2 - 1;
  g.lineJoin = 'round';
  g.lineCap = 'round';

  const disc = (fill: string, ring?: string, ringW = r * 0.2) => {
    g.beginPath();
    g.arc(cx, cy, r, 0, Math.PI * 2);
    g.fillStyle = ring ?? fill;
    g.fill();
    if (ring) {
      g.beginPath();
      g.arc(cx, cy, r - ringW, 0, Math.PI * 2);
      g.fillStyle = fill;
      g.fill();
    }
  };
  const text = (t: string, size: number, color = INK, y = cy, weight = 'bold') => {
    g.fillStyle = color;
    g.font = `${weight} ${size}px "Arial Narrow", Arial, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const m = g.measureText(t).width;
    const maxW = r * 1.5;
    if (m > maxW) g.font = `${weight} ${(size * maxW) / m}px "Arial Narrow", Arial, sans-serif`;
    g.fillText(t, cx, y);
  };
  /** Arrow pointing along angle `a` (0 = up, positive = clockwise), centred. */
  const arrow = (a: number, color: string, len = r * 1.1, shaft = r * 0.2) => {
    g.save();
    g.translate(cx, cy);
    g.rotate(a);
    g.fillStyle = color;
    g.fillRect(-shaft / 2, -len * 0.15, shaft, len * 0.65);
    g.beginPath();
    g.moveTo(0, -len / 2);
    g.lineTo(shaft * 1.7, -len * 0.12);
    g.lineTo(-shaft * 1.7, -len * 0.12);
    g.closePath();
    g.fill();
    g.restore();
  };
  /** Bent arrow: up, then turning left (-1) or right (+1). */
  const turnArrow = (dir: 1 | -1, color: string) => {
    const s = r * 0.18;
    g.strokeStyle = color;
    g.lineWidth = s;
    g.beginPath();
    g.moveTo(cx - dir * r * 0.1, cy + r * 0.55);
    g.lineTo(cx - dir * r * 0.1, cy - r * 0.05);
    g.quadraticCurveTo(cx - dir * r * 0.1, cy - r * 0.3, cx + dir * r * 0.2, cy - r * 0.3);
    g.stroke();
    g.fillStyle = color;
    g.beginPath();
    g.moveTo(cx + dir * r * 0.6, cy - r * 0.3);
    g.lineTo(cx + dir * r * 0.18, cy - r * 0.62);
    g.lineTo(cx + dir * r * 0.18, cy + r * 0.02);
    g.closePath();
    g.fill();
  };
  const slash = () => {
    g.strokeStyle = RED;
    g.lineWidth = r * 0.17;
    g.beginPath();
    g.moveTo(cx - r * 0.62, cy - r * 0.62);
    g.lineTo(cx + r * 0.62, cy + r * 0.62);
    g.stroke();
  };
  const triangle = (up: boolean, fill: string, border: string) => {
    const pts = (inset: number): [number, number][] =>
      up
        ? [
            [cx, 2 + inset * 1.6],
            [W - 2 - inset * 1.4, H - 2 - inset * 0.8],
            [2 + inset * 1.4, H - 2 - inset * 0.8],
          ]
        : [
            [2 + inset * 1.4, 2 + inset * 0.8],
            [W - 2 - inset * 1.4, 2 + inset * 0.8],
            [cx, H - 2 - inset * 1.6],
          ];
    for (const [inset, color] of [
      [0, border],
      [W * 0.09, fill],
    ] as const) {
      g.beginPath();
      pts(inset).forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
      g.closePath();
      g.fillStyle = color;
      g.fill();
    }
  };
  const diamondPlate = () => {
    g.beginPath();
    g.moveTo(cx, 1);
    g.lineTo(W - 1, cy);
    g.lineTo(cx, H - 1);
    g.lineTo(1, cy);
    g.closePath();
    g.fillStyle = INK;
    g.fill();
    g.beginPath();
    g.moveTo(cx, 6);
    g.lineTo(W - 6, cy);
    g.lineTo(cx, H - 6);
    g.lineTo(6, cy);
    g.closePath();
    g.fillStyle = YELLOW;
    g.fill();
  };
  const person = (x: number, y: number, s: number) => {
    g.fillStyle = INK;
    g.beginPath();
    g.arc(x, y - s * 0.75, s * 0.18, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = INK;
    g.lineWidth = s * 0.16;
    g.beginPath();
    g.moveTo(x, y - s * 0.55);
    g.lineTo(x, y);
    g.moveTo(x, y);
    g.lineTo(x - s * 0.25, y + s * 0.45);
    g.moveTo(x, y);
    g.lineTo(x + s * 0.25, y + s * 0.45);
    g.moveTo(x - s * 0.3, y - s * 0.3);
    g.lineTo(x + s * 0.3, y - s * 0.3);
    g.stroke();
  };
  const warnGlyph = (kind: string, y: number, s: number, color = INK) => {
    if (kind === 'ped') person(cx, y, s);
    else if (kind === 'kids') {
      person(cx - s * 0.3, y + s * 0.05, s * 0.8);
      person(cx + s * 0.3, y + s * 0.15, s * 0.65);
    } else if (kind === 'signals') {
      g.fillStyle = INK;
      g.fillRect(cx - s * 0.22, y - s * 0.7, s * 0.44, s * 1.3);
      [RED, YELLOW, '#1d9e4a'].forEach((c, i) => {
        g.beginPath();
        g.arc(cx, y - s * 0.45 + i * s * 0.4, s * 0.14, 0, Math.PI * 2);
        g.fillStyle = c;
        g.fill();
      });
    } else text('!', s * 1.4, color, y + s * 0.05);
  };

  const speed = /^(us-)?speed-(\d+)$/.exec(face);
  if (speed) {
    if (speed[1]) {
      g.fillStyle = INK;
      g.fillRect(0, 0, W, H);
      g.fillStyle = '#fff';
      g.fillRect(3, 3, W - 6, H - 6);
      text('SPEED', H * 0.14, INK, H * 0.16);
      text('LIMIT', H * 0.14, INK, H * 0.32);
      text(speed[2]!, H * 0.42, INK, H * 0.66);
    } else {
      disc('#fff', RED);
      text(speed[2]!, r * (speed[2]!.length > 2 ? 0.8 : 1.05));
    }
    return cv;
  }

  switch (face) {
    case 'stop': {
      g.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = Math.PI / 8 + (i * Math.PI) / 4;
        g.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
      }
      g.closePath();
      g.fillStyle = '#fff';
      g.fill();
      g.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = Math.PI / 8 + (i * Math.PI) / 4;
        g.lineTo(cx + Math.cos(a) * r * 0.92, cy + Math.sin(a) * r * 0.92);
      }
      g.closePath();
      g.fillStyle = RED;
      g.fill();
      text('STOP', r * 0.62, '#fff');
      break;
    }
    case 'yield':
    case 'us-yield':
      triangle(false, '#fff', RED);
      if (face === 'us-yield') text('YIELD', H * 0.16, RED, H * 0.3);
      break;
    case 'no-entry':
      disc(RED);
      g.fillStyle = '#fff';
      g.fillRect(cx - r * 0.68, cy - r * 0.16, r * 1.36, r * 0.32);
      break;
    case 'no-parking':
    case 'no-stopping':
      disc(BLUE, RED, r * 0.18);
      slash();
      if (face === 'no-stopping') {
        g.beginPath();
        g.moveTo(cx + r * 0.62, cy - r * 0.62);
        g.lineTo(cx - r * 0.62, cy + r * 0.62);
        g.stroke();
      }
      break;
    case 'no-left':
    case 'no-right':
      disc('#fff', RED);
      turnArrow(face === 'no-left' ? -1 : 1, INK);
      slash();
      break;
    case 'no-u':
      disc('#fff', RED);
      g.strokeStyle = INK;
      g.lineWidth = r * 0.16;
      g.beginPath();
      g.moveTo(cx + r * 0.25, cy + r * 0.5);
      g.lineTo(cx + r * 0.25, cy - r * 0.1);
      g.arc(cx, cy - r * 0.1, r * 0.25, 0, Math.PI, true);
      g.lineTo(cx - r * 0.25, cy + r * 0.15);
      g.stroke();
      slash();
      break;
    case 'no-straight':
      disc('#fff', RED);
      arrow(0, INK, r * 1.1, r * 0.16);
      slash();
      break;
    case 'prohibited':
      disc('#fff', RED);
      break;
    case 'arrow-left':
    case 'arrow-right':
      disc(BLUE);
      turnArrow(face === 'arrow-left' ? -1 : 1, '#fff');
      break;
    case 'arrow-straight':
      disc(BLUE);
      arrow(0, '#fff');
      break;
    case 'keep-left':
    case 'keep-right':
      disc(BLUE);
      arrow(face === 'keep-left' ? (-3 * Math.PI) / 4 : (3 * Math.PI) / 4, '#fff');
      break;
    case 'roundabout':
      disc(BLUE);
      for (let i = 0; i < 3; i++)
        arrow((i * 2 * Math.PI) / 3 + Math.PI / 2, '#fff', r * 0.55, r * 0.14);
      break;
    case 'bicycles': {
      disc(BLUE);
      g.strokeStyle = '#fff';
      g.lineWidth = r * 0.09;
      for (const x of [-0.42, 0.42]) {
        g.beginPath();
        g.arc(cx + x * r, cy + r * 0.2, r * 0.26, 0, Math.PI * 2);
        g.stroke();
      }
      g.beginPath();
      g.moveTo(cx - r * 0.42, cy + r * 0.2);
      g.lineTo(cx - r * 0.1, cy - r * 0.25);
      g.lineTo(cx + r * 0.3, cy - r * 0.25);
      g.lineTo(cx + r * 0.42, cy + r * 0.2);
      g.moveTo(cx - r * 0.1, cy - r * 0.25);
      g.lineTo(cx, cy + r * 0.2);
      g.lineTo(cx + r * 0.3, cy - r * 0.25);
      g.stroke();
      break;
    }
    case 'pedestrians':
      disc(BLUE);
      g.save();
      g.filter = 'invert(1)';
      person(cx, cy + r * 0.15, r * 0.8);
      g.restore();
      break;
    case 'oneway-straight':
      g.fillStyle = BLUE;
      g.fillRect(0, 0, W, H);
      arrow(0, '#fff', r * 1.4, r * 0.26);
      break;
    case 'oneway-left':
    case 'oneway-right':
      g.fillStyle = INK;
      g.fillRect(0, 0, W, H);
      g.fillStyle = '#fff';
      g.fillRect(3, 3, W - 6, H - 6);
      g.fillStyle = INK;
      g.fillRect(6, 6, W - 12, H - 12);
      {
        // Horizontal arrow across the plate.
        const left = face === 'oneway-left';
        const y = H / 2;
        const tip = left ? W * 0.08 : W * 0.92;
        const base = left ? W * 0.26 : W * 0.74;
        g.fillStyle = '#fff';
        g.fillRect(left ? base : W * 0.12, y - H * 0.1, W * 0.62, H * 0.2);
        g.beginPath();
        g.moveTo(tip, y);
        g.lineTo(base, y - H * 0.3);
        g.lineTo(base, y + H * 0.3);
        g.closePath();
        g.fill();
      }
      break;
    case 'info-parking':
      g.fillStyle = BLUE;
      g.fillRect(0, 0, W, H);
      g.strokeStyle = '#fff';
      g.lineWidth = 3;
      g.strokeRect(5, 5, W - 10, H - 10);
      text('P', r * 1.3, '#fff');
      break;
    case 'info-crossing':
      g.fillStyle = BLUE;
      g.fillRect(0, 0, W, H);
      g.beginPath();
      g.moveTo(cx, H * 0.14);
      g.lineTo(W * 0.86, H * 0.84);
      g.lineTo(W * 0.14, H * 0.84);
      g.closePath();
      g.fillStyle = '#fff';
      g.fill();
      person(cx, H * 0.66, r * 0.55);
      break;
    default:
      if (face.startsWith('dwarn')) {
        diamondPlate();
        warnGlyph(face.slice(6), cy + r * 0.12, r * 0.55);
      } else if (face.startsWith('warn')) {
        triangle(true, '#fff', RED);
        warnGlyph(face.slice(5), H * 0.64, H * 0.36);
      }
  }
  return cv;
}

/** Same outline in plain white (for the plate's metal back). */
export function silhouette(face: HTMLCanvasElement): HTMLCanvasElement {
  const cv = document.createElement('canvas');
  cv.width = face.width;
  cv.height = face.height;
  const g = cv.getContext('2d')!;
  g.drawImage(face, 0, 0);
  g.globalCompositeOperation = 'source-in';
  g.fillStyle = '#fff';
  g.fillRect(0, 0, cv.width, cv.height);
  return cv;
}
