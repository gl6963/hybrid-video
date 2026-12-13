// motion-kit.js — 纯时间函数物理、弧线路径与相机轨道工具集（100% 确定性）

export const clamp01 = (x) => Math.max(0, Math.min(1, x));
export const lerp = (a, b, k) => a + (b - a) * k;
export const lerpLog = (a, b, k) => Math.exp(lerp(Math.log(Math.max(1e-4, a)), Math.log(Math.max(1e-4, b)), k));
export const window01 = (t, start, end) => (end <= start ? (t >= start ? 1 : 0) : clamp01((t - start) / (end - start)));

// 确定性伪随机数（严禁 Math.random）
export function seededRng(seed = 7) {
  let s = (seed >>> 0) || 1;
  return () => {
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
    return ((s >>> 0) % 1000000) / 1000000;
  };
}

export function cubicBezier(x1, y1, x2, y2) {
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const X = (u) => ((ax * u + bx) * u + cx) * u;
  const Y = (u) => ((ay * u + by) * u + cy) * u;
  const dX = (u) => (3 * ax * u + 2 * bx) * u + cx;
  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let u = x;
    for (let i = 0; i < 6; i++) {
      const d = dX(u);
      if (Math.abs(d) < 1e-6) break;
      u -= (X(u) - x) / d;
    }
    return Y(clamp01(u));
  };
}

export const ease = {
  camera: cubicBezier(0.30, 0.00, 0.25, 1.00),
  push: cubicBezier(0.35, 0.10, 0.25, 1.00),
  reveal: cubicBezier(0.16, 1.00, 0.30, 1.00),
  travel: cubicBezier(0.22, 0.72, 0.22, 1.00),
  process: (p) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2),
  leave: cubicBezier(0.50, 0.00, 0.75, 0.40),
  fall: (p) => p * p,
  burst: cubicBezier(0.14, 1.00, 0.22, 1.00),
  backOut: (p, overshoot = 1.45) => {
    const q = p - 1;
    return 1 + q * q * ((overshoot + 1) * q + overshoot);
  },
};

export const LAG = { near: 3 / 60, mid: 5 / 60, far: 7 / 60 };
export const seg = (t, start, end, e = ease.process) => e(window01(t, start, end));

export const bump = (t, start, dur) => {
  if (!(dur > 0)) return 0;
  const u = (t - start) / dur;
  return u > 0 && u < 1 ? Math.sin(u * Math.PI) : 0;
};

export function burstHold(t, t0, { burst = 0.34, overshoot = 1.35 } = {}) {
  if (t <= t0) return 0;
  const u = clamp01((t - t0) / Math.max(0.05, burst));
  if (u >= 1) return 1;
  return ease.backOut(u, overshoot);
}

export function microTilt(index = 0, seed = 42, maxDeg = 4.0) {
  const rng = seededRng(seed * 97 + index * 31 + 13);
  const sign = rng() > 0.5 ? 1 : -1;
  const mag = 1.0 + rng() * Math.max(0.5, maxDeg - 1.0);
  return +(sign * mag).toFixed(2);
}

export function brakeTilt(dt, { dir = 1, deg = 5.5, hz = 2.6, decay = 6.2, span = 0.85 } = {}) {
  if (dt <= 0 || dt >= span) return 0;
  return dir * deg * Math.sin(dt * Math.PI * 2 * hz) * Math.exp(-dt * decay);
}

export function staggerWave(t, index, total, {
  t0 = 0, step = 0.032, dur = 0.34, pattern = 'linear', cols = 6, overshoot = 1.15,
} = {}) {
  let order = index;
  if (pattern === 'reverse') order = Math.max(0, total - 1 - index);
  else if (pattern === 'diagonal') order = Math.floor(index / Math.max(1, cols)) + (index % Math.max(1, cols));
  else if (pattern === 'center') order = Math.abs(index - (total - 1) / 2);
  const start = t0 + order * step;
  const raw = window01(t, start, start + dur);
  const eased = raw >= 1 ? 1 : raw <= 0 ? 0 : ease.backOut(raw, overshoot);
  return { raw, eased, started: t >= start, done: raw >= 1, start };
}

export function dampedStep(dt, { zeta = 0.55, omega = 9.5 } = {}) {
  if (dt <= 0 || !(omega > 0)) return 0;
  const z = Math.max(0.01, zeta);
  if (z < 1) {
    const wd = omega * Math.sqrt(1 - z * z);
    return 1 - Math.exp(-z * omega * dt) * (Math.cos(wd * dt) + ((z * omega) / wd) * Math.sin(wd * dt));
  }
  if (Math.abs(z - 1) < 1e-6) return 1 - Math.exp(-omega * dt) * (1 + omega * dt);
  const s = Math.sqrt(z * z - 1);
  const r1 = -omega * (z - s), r2 = -omega * (z + s);
  return 1 - (r2 * Math.exp(r1 * dt) - r1 * Math.exp(r2 * dt)) / (r2 - r1);
}

export function sway(dt, { hz = 1.4, decay = 3.2, span = 1.5 } = {}) {
  return dt > 0 && dt < span ? Math.sin(dt * 2 * Math.PI * hz) * Math.exp(-dt * decay) : 0;
}

export function shake(dt, { hz = 9, decay = 11, span = 0.36 } = {}) {
  return dt > 0 && dt < span ? Math.sin(dt * 2 * Math.PI * hz) * Math.exp(-dt * decay) : 0;
}

export function drop(t, t0, t1, height) {
  if (!(t1 > t0)) throw new RangeError(`drop requires t1 > t0`);
  if (t < t0) return { y: -height, squash: 0, contact: false, follower: 0, visible: false };
  if (t < t1) {
    const u = (t - t0) / (t1 - t0);
    return { y: -height * (1 - u * u), squash: -0.05 * u * u, contact: false, follower: 0, visible: true };
  }
  const dt = t - t1;
  let squash = 0;
  if (dt < 0.05) squash = 0.09 * (dt / 0.05);
  else if (dt < 0.15) squash = 0.09 + (-0.025 - 0.09) * ((dt - 0.05) / 0.10);
  else if (dt < 0.34) squash = -0.025 * (1 - (dt - 0.15) / 0.19);
  const lag = dt - LAG.near;
  const follower = lag > 0 && lag < 0.38 ? Math.sin((Math.PI * lag) / 0.17) * Math.exp(-lag / 0.16) : 0;
  return { y: 0, squash, contact: true, follower, visible: true };
}

export function cubicPath(controlPoints) {
  const dim = controlPoints[0].length;
  return (uRaw) => {
    const u = clamp01(uRaw), q = 1 - u;
    const out = new Array(dim);
    for (let i = 0; i < dim; i++) {
      out[i] = q ** 3 * controlPoints[0][i]
        + 3 * q ** 2 * u * controlPoints[1][i]
        + 3 * q * u ** 2 * controlPoints[2][i]
        + u ** 3 * controlPoints[3][i];
    }
    return out;
  };
}

export function splinePath(points, { tension = 0 } = {}) {
  const dim = points[0].length, n = points.length;
  const tangents = points.map((_, i) => {
    const pPrev = points[Math.max(0, i - 1)];
    const pNext = points[Math.min(n - 1, i + 1)];
    const factor = (1 - tension) * (i === 0 || i === n - 1 ? 1 : 0.5);
    return pPrev.map((v, j) => (pNext[j] - v) * factor);
  });
  return (uRaw) => {
    const u = clamp01(uRaw) * (n - 1);
    const idx = Math.min(n - 2, Math.floor(u));
    const s = u - idx;
    const out = new Array(dim);
    for (let j = 0; j < dim; j++) {
      out[j] = (2 * s ** 3 - 3 * s ** 2 + 1) * points[idx][j]
        + (s ** 3 - 2 * s ** 2 + s) * tangents[idx][j]
        + (-2 * s ** 3 + 3 * s ** 2) * points[idx + 1][j]
        + (s ** 3 - s ** 2) * tangents[idx + 1][j];
    }
    return out;
  };
}

export function solveFollowCamera({ wx, wy, screenX = 960, screenY = 540, zoom = 1, rot = 0, W = 1920, H = 1080 }) {
  const c = Math.cos(rot), s = Math.sin(rot);
  const dx = (screenX - W / 2) / zoom;
  const dy = (screenY - H / 2) / zoom;
  return { x: wx - (dx * c + dy * s), y: wy - (-dx * s + dy * c), zoom, rot };
}

export function handoffCamera({ followAt, destination, start, end, easeFn = ease.camera }) {
  const destAt = typeof destination === 'function' ? destination : () => destination;
  return (t) => {
    if (t <= start) return followAt(t);
    if (t >= end) return destAt(t);
    const u = seg(t, start, end, easeFn);
    const a = followAt(t), b = destAt(t);
    return {
      x: lerp(a.x, b.x, u),
      y: lerp(a.y, b.y, u),
      zoom: lerpLog(a.zoom ?? 1, b.zoom ?? 1, u),
      rot: lerp(a.rot ?? 0, b.rot ?? 0, u),
    };
  };
}

export function evalCameraTrack(t, keys) {
  if (!keys?.length) return { x: 0, y: 0, zoom: 1, rot: 0 };
  if (t <= keys[0].t) return { x: keys[0].x, y: keys[0].y, zoom: keys[0].zoom ?? 1, rot: keys[0].rot ?? 0 };
  for (let i = 1; i < keys.length; i++) {
    const k1 = keys[i];
    if (t <= k1.t) {
      const k0 = keys[i - 1];
      const p = (k1.ease || ease.camera)(window01(t, k0.t, k1.t));
      return {
        x: lerp(k0.x, k1.x, p),
        y: lerp(k0.y, k1.y, p),
        zoom: lerpLog(k0.zoom ?? 1, k1.zoom ?? 1, p),
        rot: lerp(k0.rot ?? 0, k1.rot ?? 0, p),
      };
    }
  }
  const last = keys[keys.length - 1];
  return { x: last.x, y: last.y, zoom: last.zoom ?? 1, rot: last.rot ?? 0 };
}

export function createCameraRig(rawKeys = [], { W = 1920, H = 1080 } = {}) {
  const resolved = [...rawKeys]
    .sort((a, b) => a.t - b.t)
    .map((k) => {
      const zoom = Math.max(1e-4, k.zoom ?? 1);
      const rot = k.rot ?? 0;
      if (k.follow) {
        return { t: k.t, ...solveFollowCamera({ wx: k.follow.wx, wy: k.follow.wy, screenX: k.follow.screenX ?? W / 2, screenY: k.follow.screenY ?? H / 2, zoom, rot, W, H }), ease: k.ease };
      }
      return { t: k.t, x: k.x ?? 0, y: k.y ?? 0, zoom, rot, ease: k.ease };
    });
  return { keys: resolved, at: (t) => evalCameraTrack(t, resolved) };
}
