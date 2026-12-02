const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const FB_W = 88;
const FB_H = 40;
const SIDES = 6;
const lightDir = { x: 0.45, y: -0.55, z: 0.7 };

function quantizeLight(n) {
  if (n > 0.7) return 0.95;
  if (n > 0.4) return 0.65;
  if (n > 0.15) return 0.4;
  return 0.18;
}

function faceColor(hue, nx, ny, nz, midX = 0) {
  const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
  const ndot = (nx * lightDir.x + ny * lightDir.y + nz * lightDir.z) / len;
  const lit = quantizeLight(Math.max(0, ndot));
  // Classic softgel: one half slightly darker
  const halfBias = midX >= 0 ? -6 : 4;
  const L = Math.round(22 + lit * 38 + halfBias);
  const S = 88;
  return `hsl(${hue}, ${S}%, ${Math.max(12, Math.min(72, L))}%)`;
}

function project(x, y, z, yaw, pitch) {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);

  let x1 = x * cy + z * sy;
  let z1 = -x * sy + z * cy;
  let y1 = y * cp - z1 * sp;
  z1 = y * sp + z1 * cp;

  const persp = 1 + z1 * 0.014;
  return {
    x: Math.round(x1 * persp),
    y: Math.round(y1 * persp * 0.9),
    z: z1,
  };
}

function jitter(seed) {
  const n = Math.sin(seed * 127.1) * 43758.5453;
  return (n - Math.floor(n)) * 2 - 1;
}

function buildPillMesh(roll) {
  const faces = [];
  // Classic softgel proportions: short cylinder + round caps.
  const R = 8.5;
  const halfBody = 13;
  const hemiSteps = 2;
  const bodySegs = 3;

  function ring(x, scale) {
    const pts = [];
    for (let i = 0; i < SIDES; i += 1) {
      const a = (i / SIDES) * Math.PI * 2 + roll;
      pts.push({
        x,
        y: Math.cos(a) * R * scale,
        z: Math.sin(a) * R * scale,
      });
    }
    return pts;
  }

  const rings = [];
  // Left hemisphere only
  for (let h = hemiSteps; h >= 1; h -= 1) {
    const t = h / hemiSteps;
    const ang = (t * Math.PI) / 2;
    rings.push(ring(-halfBody - Math.cos(ang) * R, Math.sin(ang)));
  }
  // Straight cylindrical body
  for (let i = 0; i <= bodySegs; i += 1) {
    const x = -halfBody + (i / bodySegs) * (halfBody * 2);
    rings.push(ring(x, 1));
  }
  // Right hemisphere only
  for (let h = 1; h <= hemiSteps; h += 1) {
    const t = h / hemiSteps;
    const ang = (t * Math.PI) / 2;
    rings.push(ring(halfBody + Math.sin(ang) * R, Math.cos(ang)));
  }

  for (let r = 0; r < rings.length - 1; r += 1) {
    const a = rings[r];
    const b = rings[r + 1];
    for (let i = 0; i < SIDES; i += 1) {
      const j = (i + 1) % SIDES;
      faces.push([a[i], a[j], b[j]]);
      faces.push([a[i], b[j], b[i]]);
    }
  }
  return { faces, R };
}

function drawPS1Pill(canvas, hue, roll, yaw, pitch, frameId) {
  const ctx = canvas.getContext('2d');
  if (!canvas._fb || canvas._fb.width !== FB_W || canvas._fb.height !== FB_H) {
    canvas._fb = document.createElement('canvas');
    canvas._fb.width = FB_W;
    canvas._fb.height = FB_H;
  }
  const fb = canvas._fb;
  const fctx = fb.getContext('2d');
  fctx.imageSmoothingEnabled = false;
  fctx.clearRect(0, 0, FB_W, FB_H);

  // Blocky shadow under the long capsule
  fctx.fillStyle = 'rgba(0,0,0,0.4)';
  fctx.fillRect(18, FB_H - 4, FB_W - 36, 2);

  const { faces, R } = buildPillMesh(roll);
  const drawn = [];

  for (const tri of faces) {
    const pts = tri.map((p, idx) => {
      const jx = reduceMotion ? 0 : jitter(frameId * 0.2 + p.x * 2.1 + p.y * 3.7 + idx) * 0.7;
      const jy = reduceMotion ? 0 : jitter(frameId * 0.2 + p.z * 4.3 + p.y * 1.9 + idx * 3) * 0.7;
      const pr = project(p.x + jx, p.y + jy, p.z, yaw, pitch);
      return {
        x: Math.round(FB_W / 2 + pr.x),
        y: Math.round(FB_H / 2 + pr.y),
        z: pr.z,
        wx: p.x,
        wy: p.y,
        wz: p.z,
      };
    });

    const e1x = pts[1].wx - pts[0].wx;
    const e1y = pts[1].wy - pts[0].wy;
    const e1z = pts[1].wz - pts[0].wz;
    const e2x = pts[2].wx - pts[0].wx;
    const e2y = pts[2].wy - pts[0].wy;
    const e2z = pts[2].wz - pts[0].wz;
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;

    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    let nxx = nx * cy + nz * sy;
    let nzz = -nx * sy + nz * cy;
    let nyy = ny * cp - nzz * sp;
    nzz = ny * sp + nzz * cp;

    const area =
      (pts[1].x - pts[0].x) * (pts[2].y - pts[0].y) -
      (pts[2].x - pts[0].x) * (pts[1].y - pts[0].y);
    if (area === 0) continue;

    // Keep the front-facing winding; flip color path if needed
    const ordered = area > 0 ? pts : [pts[0], pts[2], pts[1]];
    if (area < 0) {
      nxx = -nxx;
      nyy = -nyy;
      nzz = -nzz;
    }

    const midX = (tri[0].x + tri[1].x + tri[2].x) / 3;
    drawn.push({
      pts: ordered,
      z: (pts[0].z + pts[1].z + pts[2].z) / 3,
      color: faceColor(hue, nxx, nyy, nzz, midX),
    });
  }

  drawn.sort((a, b) => a.z - b.z);

  for (const face of drawn) {
    fctx.beginPath();
    fctx.moveTo(face.pts[0].x, face.pts[0].y);
    fctx.lineTo(face.pts[1].x, face.pts[1].y);
    fctx.lineTo(face.pts[2].x, face.pts[2].y);
    fctx.closePath();
    fctx.fillStyle = face.color;
    fctx.fill();
    fctx.strokeStyle = 'rgba(0,0,0,0.55)';
    fctx.lineWidth = 1;
    fctx.stroke();
  }

  // Softgel seam down the middle
  const a = project(0, -R, 0, yaw, pitch);
  const b = project(0, R, 0, yaw, pitch);
  fctx.strokeStyle = 'rgba(255,255,255,0.3)';
  fctx.beginPath();
  fctx.moveTo(Math.round(FB_W / 2 + a.x), Math.round(FB_H / 2 + a.y));
  fctx.lineTo(Math.round(FB_W / 2 + b.x), Math.round(FB_H / 2 + b.y));
  fctx.stroke();

  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(fb, 0, 0, canvas.width, canvas.height);
}

export function initPS1Pills(selector = '.pill-canvas') {
  const pills = [...document.querySelectorAll(selector)].map((canvas) => ({
    canvas,
    hue: Number(canvas.dataset.hue || 217),
    speed: Number(canvas.dataset.speed || 1),
    roll: 0.2,
    yaw: -0.6,
    pitch: 0.35,
    frameId: 0,
  }));

  if (!pills.length) return;

  const started = performance.now();

  function frame(now) {
    const t = (now - started) / 1000;
    for (const pill of pills) {
      pill.frameId += 1;
      if (!reduceMotion) {
        const hovered = pill.canvas.closest('a:hover, a:focus-visible');
        const spd = hovered ? 4.6 : 1.9;
        pill.roll = Math.round(t * pill.speed * spd * 16) / 16;
        pill.yaw = Math.round((-0.6 + Math.sin(t * 0.75 * Math.sign(pill.speed || 1)) * 0.4) * 20) / 20;
        pill.pitch = Math.round((0.32 + Math.cos(t * 0.85) * 0.1) * 20) / 20;
      }
      drawPS1Pill(pill.canvas, pill.hue, pill.roll, pill.yaw, pill.pitch, pill.frameId);
    }
    if (!reduceMotion) requestAnimationFrame(frame);
  }

  for (const pill of pills) {
    drawPS1Pill(pill.canvas, pill.hue, 0.3, -0.6, 0.35, 0);
  }
  if (!reduceMotion) requestAnimationFrame(frame);
  else {
    for (const pill of pills) drawPS1Pill(pill.canvas, pill.hue, 0.7, -0.55, 0.35, 0);
  }
}
