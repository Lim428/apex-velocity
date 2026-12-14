/**
 * Closed Catmull-Rom track spline generator, surface query, and preset circuits.
 */

function catmullRom(p0, p1, p2, p3, t) {
  const t2 = t * t;
  const t3 = t2 * t;
  return {
    x:
      0.5 *
      (2 * p1.x +
        (-p0.x + p2.x) * t +
        (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
        (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
    y:
      0.5 *
      (2 * p1.y +
        (-p0.y + p2.y) * t +
        (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 +
        (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3),
  };
}

function buildTrackGeometry(def) {
  const pts = def.controlPoints;
  const n = pts.length;
  const subdivisions = 36;
  const raw = [];

  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const p3 = pts[(i + 2) % n];
    for (let j = 0; j < subdivisions; j++) {
      raw.push(catmullRom(p0, p1, p2, p3, j / subdivisions));
    }
  }

  // Compute cumulative arc length & resample at uniform spacing for consistent progress & AI
  const lengths = [0];
  let totalLength = 0;
  for (let i = 1; i <= raw.length; i++) {
    const a = raw[i - 1];
    const b = raw[i % raw.length];
    totalLength += Math.hypot(b.x - a.x, b.y - a.y);
    lengths.push(totalLength);
  }

  const sampleCount = 420;
  const samples = [];
  let rawIdx = 0;
  for (let k = 0; k < sampleCount; k++) {
    const targetLen = (k / sampleCount) * totalLength;
    while (rawIdx < raw.length - 1 && lengths[rawIdx + 1] < targetLen) {
      rawIdx++;
    }
    const segLen = lengths[rawIdx + 1] - lengths[rawIdx] || 1;
    const alpha = (targetLen - lengths[rawIdx]) / segLen;
    const a = raw[rawIdx];
    const b = raw[(rawIdx + 1) % raw.length];
    samples.push({
      x: a.x + (b.x - a.x) * alpha,
      y: a.y + (b.y - a.y) * alpha,
      progress: k / sampleCount,
    });
  }

  // Compute tangent, normal, and curvature for each sample
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < sampleCount; i++) {
    const prev = samples[(i - 1 + sampleCount) % sampleCount];
    const curr = samples[i];
    const next = samples[(i + 1) % sampleCount];
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const len = Math.hypot(dx, dy) || 1;
    curr.tx = dx / len;
    curr.ty = dy / len;
    curr.nx = -curr.ty;
    curr.ny = curr.tx;

    const dx1 = curr.x - prev.x;
    const dy1 = curr.y - prev.y;
    const dx2 = next.x - curr.x;
    const dy2 = next.y - curr.y;
    const cross = dx1 * dy2 - dy1 * dx2;
    curr.curvature = Math.abs(cross) / (Math.hypot(dx1, dy1) * Math.hypot(dx2, dy2) + 1e-5);

    minX = Math.min(minX, curr.x);
    minY = Math.min(minY, curr.y);
    maxX = Math.max(maxX, curr.x);
    maxY = Math.max(maxY, curr.y);
  }

  // Deterministic trackside scenery outside the barrier
  const props = [];
  const halfW = def.roadWidth / 2;
  const barrierOffset = halfW + 92;
  let seed = def.seed;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  for (let i = 0; i < 95; i++) {
    const s = samples[Math.floor(rand() * sampleCount)];
    const side = rand() > 0.5 ? 1 : -1;
    const dist = barrierOffset + 35 + rand() * 240;
    const px = s.x + s.nx * side * dist;
    const py = s.y + s.ny * side * dist;

    // Ensure prop is not encroaching on another part of the track
    let tooClose = false;
    for (let j = 0; j < sampleCount; j += 4) {
      if (Math.hypot(px - samples[j].x, py - samples[j].y) < barrierOffset + 22) {
        tooClose = true;
        break;
      }
    }
    if (!tooClose) {
      props.push({
        x: px,
        y: py,
        radius: 16 + rand() * 22,
        type: rand() > 0.25 ? 'tree' : 'light',
      });
    }
  }

  return {
    ...def,
    halfWidth: halfW,
    kerbWidth: 14,
    barrierOffset,
    totalLength,
    samples,
    props,
    bounds: {
      minX: minX - barrierOffset - 120,
      minY: minY - barrierOffset - 120,
      maxX: maxX + barrierOffset + 120,
      maxY: maxY + barrierOffset + 120,
    },
  };
}

const TRACK_DEFINITIONS = [
  {
    id: 'sunset-gp',
    name: 'Sunset Circuit',
    difficulty: 'Balanced · Fast Sweeps',
    laps: 3,
    roadWidth: 168,
    seed: 42,
    theme: {
      grass: '#17281e',
      grassAlt: '#1b2f23',
      asphalt: '#252a34',
      kerbA: '#ff3b5c',
      kerbB: '#f1f5f9',
      propColor: '#1f4e34',
      accent: '#ff3b5c',
    },
    controlPoints: [
      { x: 0, y: 0 },
      { x: 680, y: -30 },
      { x: 1220, y: 120 },
      { x: 1360, y: 600 },
      { x: 1040, y: 980 },
      { x: 520, y: 840 },
      { x: 140, y: 1080 },
      { x: -460, y: 980 },
      { x: -720, y: 520 },
      { x: -520, y: 80 },
    ],
  },
  {
    id: 'neon-hairpins',
    name: 'Neon Hairpins',
    difficulty: 'Technical · Sharp Corners',
    laps: 3,
    roadWidth: 154,
    seed: 137,
    theme: {
      grass: '#131624',
      grassAlt: '#171b2d',
      asphalt: '#222636',
      kerbA: '#00e5ff',
      kerbB: '#ffffff',
      propColor: '#1f2947',
      accent: '#00e5ff',
    },
    controlPoints: [
      { x: 0, y: 0 },
      { x: 760, y: 0 },
      { x: 1120, y: 240 },
      { x: 920, y: 540 },
      { x: 460, y: 420 },
      { x: 420, y: 820 },
      { x: 980, y: 960 },
      { x: 840, y: 1340 },
      { x: -180, y: 1220 },
      { x: -580, y: 760 },
      { x: -320, y: 360 },
      { x: -540, y: 80 },
    ],
  },
  {
    id: 'desert-apex',
    name: 'Canyon Speedway',
    difficulty: 'High Speed · Wide Track',
    laps: 3,
    roadWidth: 185,
    seed: 909,
    theme: {
      grass: '#2d2016',
      grassAlt: '#34251a',
      asphalt: '#2b2b31',
      kerbA: '#ffb703',
      kerbB: '#f8fafc',
      propColor: '#5c3c24',
      accent: '#ffb703',
    },
    controlPoints: [
      { x: 0, y: 0 },
      { x: 860, y: -40 },
      { x: 1520, y: 180 },
      { x: 1620, y: 720 },
      { x: 1120, y: 1080 },
      { x: 240, y: 1040 },
      { x: -520, y: 920 },
      { x: -780, y: 420 },
      { x: -540, y: 40 },
    ],
  },
];

export const TRACKS = TRACK_DEFINITIONS.map(buildTrackGeometry);

/**
 * Finds the closest sample on the track to world coordinates (x, y).
 */
export function findNearestTrackPoint(track, x, y) {
  const samples = track.samples;
  let bestIdx = 0;
  let bestDistSq = Infinity;
  for (let i = 0; i < samples.length; i++) {
    const dx = x - samples[i].x;
    const dy = y - samples[i].y;
    const dSq = dx * dx + dy * dy;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestIdx = i;
    }
  }
  const sample = samples[bestIdx];
  const dist = Math.sqrt(bestDistSq);
  // Signed lateral offset along normal
  const lateral = (x - sample.x) * sample.nx + (y - sample.y) * sample.ny;
  return { index: bestIdx, sample, dist, lateral };
}
