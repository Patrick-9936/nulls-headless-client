'use strict';
// Hand-translated hot Wildcat simulation functions (fid -> factory(meta) -> fn)

const F = {};

// --- PRNG (mulberry32-based xoshiro-like, fn510-514) ---
function rotl32(x, r) { return ((x << r) | (x >>> (32 - r))) >>> 0; }
function makeMulberry(seed) {
  let t = seed | 0;
  return function () {
    t = (t + 2654435769) | 0;
    let z = t;
    z = Math.imul(z ^ (z >>> 16), 569420461);
    z = Math.imul(z ^ (z >>> 15), 1935289751);
    z = z ^ (z >>> 15);
    return z >>> 0;
  };
}
F[510] = function (meta) {
  return function (seed) {
    const fieldInit = meta.closure[0].v;
    if (typeof fieldInit === 'function') fieldInit.call(this);
    if (!Number.isFinite(seed)) throw new Error('invalid seed: ' + seed);
    this.seed = seed >>> 0;
    const g = makeMulberry(this.seed);
    const a = (g() ^ 2204081989) >>> 0;
    const b = (g() ^ 3805007870) >>> 0;
    const c = (g() ^ 4262898547) >>> 0;
    const d = (g() ^ 4186933668) >>> 0;
    this._a = (a | b | c | d) === 0 ? 1 : a;
    this._b = b; this._c = c; this._d = d;
  };
};
F[511] = function (meta) {
  return function () {
    const bOld = this._b;
    const out = Math.imul(rotl32(Math.imul(bOld, 5), 7), 9) >>> 0;
    const shifted = (bOld << 9) >>> 0;
    let a = this._a, b = bOld, c = this._c, d = this._d;
    c = c ^ a;
    d = d ^ b;
    b = b ^ c;
    a = a ^ d;
    c = c ^ shifted;
    d = rotl32(d, 11);
    this._a = a; this._b = b; this._c = c; this._d = d;
    return out / 4294967296;
  };
};
F[512] = function (meta) {
  return function (n) {
    if (!Number.isInteger(n) || n <= 0) throw new Error('int() needs a positive integer, got ' + n);
    return Math.floor(this.next() * n);
  };
};
F[513] = function (meta) {
  return function (min, max) {
    if (!Number.isInteger(min) || !Number.isInteger(max) || max < min) throw new RangeError('randInt() needs integers with min <= max, got [' + min + ', ' + max + ']');
    return min + this.int(max - min + 1);
  };
};
F[514] = function (meta) {
  return function (min, max) {
    return min + (max - min) * this.next();
  };
};

// --- table interpolation / small math helpers ---
function tableInterp(tbl, x) {
  const n = tbl.length;
  if (x <= tbl[0][0]) return tbl[0][1];
  if (x >= tbl[n - 1][0]) return tbl[n - 1][1];
  let lo = 1, hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (x > tbl[mid][0]) lo = mid + 1; else hi = mid;
  }
  const p = tbl[lo], q = tbl[lo - 1];
  const t = (x - q[0]) / (p[0] - q[0]);
  return q[1] + t * (p[1] - q[1]);
}
function horner(arr, k) {
  let acc = 0;
  for (let i = arr.length - 1; i >= 0; i--) acc = acc * k + arr[i];
  return acc;
}
function clamp3(a, b, c) {
  if (a < b) return b;
  if (a > c) return c;
  return a;
}
F[207] = function (meta) {
  return function (a, b, c) { if (a < b) return b; if (a > c) return c; return a; };
};
F[243] = function (meta) {
  return function (arr, k) { let acc = 0; for (let i = arr.length - 1; i >= 0; i--) acc = acc * k + arr[i]; return acc; };
};
F[399] = function (meta) {
  return function (tbl, x) { return tableInterp(tbl, x); };
};
F[518] = function (meta) {
  let tbl = null;
  return function (x) {
    if (tbl === null) tbl = meta.closure[1].v;
    return tableInterp(tbl, x);
  };
};
F[519] = function (meta) { return function () { return 0.3; }; };
F[411] = function (meta) {
  return function (alt) {
    const R = meta.closure[0].v, g = meta.closure[1].v;
    const t = R / (R + Math.max(alt, 0));
    return g * t * t;
  };
};
F[244] = function (meta) {
  return function (flag, y) {
    const e = -0.756579301809 + 1.35034249993 * y;
    return Math.pow(10, tableInterp(flag ? meta.closure[1].v : meta.closure[2].v, e));
  };
};
F[254] = function (meta) {
  return function (flag, val) {
    const Fe = meta.closure[1].v, Ne = meta.closure[2].v;
    const c = clamp3(val, Fe, Ne);
    let res = meta.closure[3].v(flag, Math.log10(c * meta.closure[4].v)) * meta.closure[5].v;
    if (val < Fe) res *= Math.pow(Fe / val, 3);
    else if (val > Ne) res *= Ne / val;
    return res;
  };
};
F[255] = function (meta) {
  return function (val) { return meta.closure[0].v(false, val); };
};

// --- standard atmosphere fn398 ---
function atmosphere(h, tempC, out) {
  if (tempC === undefined) tempC = 15;
  if (out === undefined) out = { temperatureK: 0, pressurePa: 0, densityKgM3: 0, soundSpeedMs: 0 };
  const hh = Math.max(h, 0);
  let T, P;
  if (hh < 11000) {
    T = 288.15 - 0.0065 * hh;
    P = 101325 * Math.pow(T / 288.15, 5.25588);
  } else if (hh < 20000) {
    T = 216.65;
    P = 22632.1 * Math.exp(-9.80665 * (hh - 11000) / (287.05287 * 216.65));
  } else if (hh < 32000) {
    T = 216.65 + 0.001 * (hh - 20000);
    P = 5474.89 * Math.pow(T / 216.65, -34.1632);
  } else if (hh < 47000) {
    T = 228.65 + 0.0028 * (hh - 32000);
    P = 868.019 * Math.pow(T / 228.65, -12.2011);
  } else if (hh < 51000) {
    T = 270.65;
    P = 110.906 * Math.exp(-9.80665 * (hh - 47000) / (287.05287 * 270.65));
  } else if (hh < 71000) {
    T = 270.65 - 0.0028 * (hh - 51000);
    P = 66.9389 * Math.pow(T / 270.65, 12.2011);
  } else if (hh < 84852) {
    T = 214.65 - 0.002 * (hh - 71000);
    P = 3.95642 * Math.pow(T / 214.65, 17.0816);
  } else {
    T = 186.87;
    P = 0.3734 * Math.exp(-9.80665 * (hh - 84852) / (287.05287 * 186.87));
  }
  const tK = Math.max(T + tempC - 15, 150);
  out.temperatureK = tK;
  out.pressurePa = P;
  out.densityKgM3 = P / (287.05287 * tK);
  out.soundSpeedMs = Math.sqrt(1.4 * 287.05287 * tK);
  return out;
}
F[398] = function (meta) {
  return function (h, tempC, out) { return atmosphere(h, tempC, out); };
};

// --- projectile derivative fn413 ---
function gravityAtAltitude(alt) {
  const t = 6371000 / (6371000 + Math.max(alt, 0));
  return 9.80665 * t * t;
}
function cd9m(m) {
  if (m <= 0) return 0.14;
  if (m >= 20) return 0.105;
  if (m <= 0.8) return 0.14 + ((m - 0) / (0.8 - 0)) * (0.14 - 0.14);
  if (m <= 1.05) return 0.14 + ((m - 0.8) / (1.05 - 0.8)) * (0.25 - 0.14);
  if (m <= 1.5) return 0.25 + ((m - 1.05) / (1.5 - 1.05)) * (0.21 - 0.25);
  if (m <= 3) return 0.21 + ((m - 1.5) / (3 - 1.5)) * (0.154 - 0.21);
  if (m <= 6) return 0.154 + ((m - 3) / (6 - 3)) * (0.119 - 0.154);
  if (m <= 8) return 0.119 + ((m - 6) / (8 - 6)) * (0.105 - 0.119);
  return 0.105 + ((m - 8) / (20 - 8)) * (0.105 - 0.105);
}
function gtHand(obj, x, y, z, vx, vy, vz, mass, time, out, atm) {
  const spec = obj.spec;
  atmosphere(z, obj.temperatureC, atm);
  const vrx = vx - obj.wx;
  const vry = vy - obj.wy;
  const vrz = vz;
  const vrel = Math.sqrt(vrx * vrx + vry * vry + vrz * vrz);
  const vtot = Math.sqrt(vx * vx + vy * vy + vz * vz);
  const vhor = Math.sqrt(vx * vx + vy * vy);
  const mach = vrel / atm.soundSpeedMs;
  const q = 0.5 * atm.densityKgM3 * vrel * vrel;
  let cd = spec.name === '9M723' ? cd9m(mach) : (spec.name === 'NGB-500' ? 0.3 : spec.cd(mach));
  const _gt = 6371000 / (6371000 + Math.max(z, 0));
  const gz = 9.80665 * _gt * _gt;
  let ax = 0, ay = 0, az = -gz;
  let dm = 0;
  const thrustActive = obj.propellant > 0 && obj.burnTime > 0 && time < obj.burnTimeEff && mass > obj.burnoutMass + 1e-9;
  if (thrustActive) {
    let cosEl, sinEl;
    if (obj.depressed) {
      const frac = clamp3(time / Math.max(obj.burnTimeEff, 1e-9), 0, 1);
      const ang = (85 + (27.5 - 85) * frac) * Math.PI / 180;
      cosEl = Math.cos(ang); sinEl = Math.sin(ang);
    } else {
      cosEl = obj.fixedCosEl; sinEl = obj.fixedSinEl;
    }
    ax += obj.thrust * cosEl * obj.cosAz / mass;
    ay += obj.thrust * cosEl * obj.sinAz / mass;
    az += obj.thrust * sinEl / mass;
    dm = -obj.mdot;
  }
  const liftAccelCap = spec.clMax * q * spec.refAreaM2 / Math.max(mass, 1);
  const maxAcc = Math.min(spec.maxLoadG * 9.80665, liftAccelCap);
  let cl = 0;
  if (vtot > 1e-6 && vrel > 1e-6) {
    const aboveBurst = !obj.isBomb || z > obj.burstHeightM;
    if (obj.guided && !thrustActive && aboveBurst) {
      const dx = obj.targetX - x;
      const dy = obj.targetY - y;
      const rng = Math.sqrt(dx * dx + dy * dy);
      if (vhor > 1e-6 && rng > 1) {
        const brg = Math.atan2(vx * dy - vy * dx, vx * dx + vy * dy);
        const latAcc = clamp3(2.5 * brg * vhor, -maxAcc, maxAcc);
        ax += latAcc * (-vy / vhor);
        ay += latAcc * (vx / vhor);
      }
      let cmdAngle;
      if (spec.kind === 'rocket' && obj.depressed && z > 2000) {
        cmdAngle = -(15 * Math.PI / 180);
      } else if (spec.kind === 'rocket' && z < 2000 && vz < 0) {
        cmdAngle = -(obj.impactAngleDeg * Math.PI / 180);
      } else if (spec.kind === 'bomb' && obj.glide && spec.liftToDrag) {
        const ld = spec.liftToDrag;
        const reach = Math.max(z, 0) * ld;
        if (rng > reach * 0.9) cmdAngle = -Math.atan(1 / ld);
        else cmdAngle = Math.atan2(obj.targetZ - z, Math.max(rng, 1));
      }
      if (cmdAngle !== undefined && vhor > 1e-6) {
        const gamma = Math.atan2(vz, Math.max(vhor, 1e-6));
        const err = cmdAngle - gamma;
        let cmdAcc = gz * (vhor / vtot) + 1.5 * err * vtot;
        cmdAcc = clamp3(cmdAcc, -maxAcc, maxAcc);
        let clCmd = mass * cmdAcc / Math.max(q * spec.refAreaM2, 1e-6);
        clCmd = clamp3(clCmd, -spec.clMax, spec.clMax);
        cl = clCmd;
        const acc = clCmd * q * spec.refAreaM2 / mass;
        const den = vtot * Math.max(vhor, 1e-6);
        ax += acc * ((-vx * vz) / den);
        ay += acc * ((-vy * vz) / den);
        az += acc * (vhor / vtot);
      }
    }
  }
  if (spec.liftToDrag && (obj.glide || obj.depressed) && Math.abs(cl) > 1e-9) {
    cd += Math.abs(cl) / spec.liftToDrag;
  }
  if (vrel > 1e-6) {
    const dragAcc = q * cd * spec.refAreaM2 / mass / vrel;
    ax -= dragAcc * vrx;
    ay -= dragAcc * vry;
    az -= dragAcc * vrz;
  }
  out.vx = vx; out.vy = vy; out.vz = vz;
  out.ax = ax; out.ay = ay; out.az = az; out.dm = dm;
}
F[413] = function (meta) { return gtHand; };

// --- RK4 integrator fn414 ---
function rk4Step(f, y, t, h, out, buf) {
  const half = h / 2;
  const k1 = buf.k1, k2 = buf.k2, k3 = buf.k3, k4 = buf.k4, atm = buf.atm;
  gtHand(f, y.x, y.y, y.z, y.vx, y.vy, y.vz, y.massKg, t, k1, atm);
  gtHand(f,
    y.x + half * k1.vx, y.y + half * k1.vy, y.z + half * k1.vz,
    y.vx + half * k1.ax, y.vy + half * k1.ay, y.vz + half * k1.az,
    y.massKg + half * k1.dm, t, k2, atm);
  gtHand(f,
    y.x + half * k2.vx, y.y + half * k2.vy, y.z + half * k2.vz,
    y.vx + half * k2.ax, y.vy + half * k2.ay, y.vz + half * k2.az,
    y.massKg + half * k2.dm, t + half, k3, atm);
  gtHand(f,
    y.x + h * k3.vx, y.y + h * k3.vy, y.z + h * k3.vz,
    y.vx + h * k3.ax, y.vy + h * k3.ay, y.vz + h * k3.az,
    y.massKg + h * k3.dm, t + h, k4, atm);
  const sixth = h / 6;
  out.x = y.x + sixth * (k1.vx + 2 * k2.vx + 2 * k3.vx + k4.vx);
  out.y = y.y + sixth * (k1.vy + 2 * k2.vy + 2 * k3.vy + k4.vy);
  out.z = y.z + sixth * (k1.vz + 2 * k2.vz + 2 * k3.vz + k4.vz);
  out.vx = y.vx + sixth * (k1.ax + 2 * k2.ax + 2 * k3.ax + k4.ax);
  out.vy = y.vy + sixth * (k1.ay + 2 * k2.ay + 2 * k3.ay + k4.ay);
  out.vz = y.vz + sixth * (k1.az + 2 * k2.az + 2 * k3.az + k4.az);
  out.massKg = Math.max(y.massKg + sixth * (k1.dm + 2 * k2.dm + 2 * k3.dm + k4.dm), f.burnoutMass);
}
F[414] = function (meta) { return rk4Step; };

// --- tiny helpers ---
F[208] = function (meta) { return function (x) { return clamp3(x, 0, 1); }; };
F[209] = function (meta) { return function (d) { return d * Math.PI / 180; }; };
F[212] = function (meta) { return function (a, b, t) { return a + (b - a) * t; }; };
F[330] = function (meta) { return function (x, r) { return rotl32(x, r); }; };

// --- segment vs building footprint intersection fn344 ---
function segHit(ax, ay, bx, by, sh) {
  const dx = bx - ax, dy = by - ay;
  if (Math.abs(dx) + Math.abs(dy) < 1e-9) return undefined;
  if (sh.circle) {
    const px = ax - sh.x, py = ay - sh.y;
    const r = sh.halfW;
    const A = dx * dx + dy * dy;
    const B = 2 * (px * dx + py * dy);
    const C = px * px + py * py - r * r;
    const disc = B * B - 4 * A * C;
    if (disc <= 0) return undefined;
    const sq = Math.sqrt(disc);
    const t0 = (-B - sq) / (2 * A);
    const t1 = (-B + sq) / (2 * A);
    const lo = Math.max(0, Math.min(t0, t1));
    const hi = Math.min(1, Math.max(t0, t1));
    if (hi <= lo) return undefined;
    return { frac: hi - lo, midT: 0.5 * (lo + hi) };
  }
  const cs = sh.cos, sn = sh.sin;
  const p0x = ax - sh.x, p0y = ay - sh.y;
  const p1x = bx - sh.x, p1y = by - sh.y;
  const u0 = p0x * cs + p0y * sn;
  const v0 = -p0x * sn + p0y * cs;
  const u1 = p1x * cs + p1y * sn;
  const v1 = -p1x * sn + p1y * cs;
  const du = u1 - u0, dv = v1 - v0;
  let tmin = 0, tmax = 1;
  if (Math.abs(du) < 1e-12) {
    if (u0 < -sh.halfW || u0 > sh.halfW) return undefined;
  } else {
    let a = (-sh.halfW - u0) / du;
    let b = (sh.halfW - u0) / du;
    if (a > b) { const tmp = a; a = b; b = tmp; }
    tmin = Math.max(tmin, a);
    tmax = Math.min(tmax, b);
    if (tmin > tmax) return undefined;
  }
  if (Math.abs(dv) < 1e-12) {
    if (v0 < -sh.halfD || v0 > sh.halfD) return undefined;
  } else {
    let a = (-sh.halfD - v0) / dv;
    let b = (sh.halfD - v0) / dv;
    if (a > b) { const tmp = a; a = b; b = tmp; }
    tmin = Math.max(tmin, a);
    tmax = Math.min(tmax, b);
    if (tmin > tmax) return undefined;
  }
  if (!(tmax > tmin)) return undefined;
  return { frac: tmax - tmin, midT: 0.5 * (tmin + tmax) };
}
F[344] = function (meta) { return segHit; };

// --- optical depth / line of sight attenuation fn345 ---
F[345] = function (meta) {
  return function (p0, p1, buildings, opts) {
    opts = opts || {};
    const es = meta.closure[0].v;
    const opacityPerM = opts.opacityPerM != null ? opts.opacityPerM : 0.02;
    const excludeId = opts.excludeId;
    const shapes = es(buildings);
    const dx = p1.x - p0.x, dy = p1.y - p0.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    let tau = 0;
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      if (excludeId !== undefined && b.id === excludeId) continue;
      const sh = shapes[i];
      if (sh === undefined) continue;
      const hit = segHit(p0.x, p0.y, p1.x, p1.y, sh);
      if (hit === undefined) continue;
      const zHit = p0.z + hit.midT * (p1.z - p0.z);
      const h = sh.height - zHit;
      if (h <= 0) continue;
      const len = hit.frac * dist;
      tau += (h / Math.max(sh.height, 1)) * len * opacityPerM;
    }
    const t = 1 - Math.exp(-tau);
    return t < 0 ? 0 : (t > 1 ? 1 : t);
  };
};

// --- thin-film / exponential helper fn271 ---
F[271] = function (meta) {
  return function (x) {
    if (x < 0.001) return 0.5 - x / 6 + x * x / 24;
    return (x - 1 + Math.exp(-x)) / (x * x);
  };
};

// --- trajectory setup / integration (fn410, fn412, fn415, fn416, fn417, fn418) ---
F[410] = function (meta) {
  return function () { return { vx: 0, vy: 0, vz: 0, ax: 0, ay: 0, az: 0, dm: 0 }; };
};
function profileAngle(profile) {
  if (profile === 'depressed') return 27.5;
  if (profile === 'lofted') return 60;
  if (profile === 'standard') return 45;
  return undefined;
}
function buildProjectile(arg0) {
  const spec = arg0.spec;
  const prop = spec.propellantKg ?? 0;
  const burnTime = spec.burnTimeS ?? 0;
  const mdot = burnTime > 0 ? prop / burnTime : 0;
  const windAz = arg0.windToDeg * Math.PI / 180;
  const az = Math.atan2(arg0.impact.y - arg0.start.y, arg0.impact.x - arg0.start.x);
  const el = profileAngle(arg0.profile) * Math.PI / 180;
  return {
    spec: spec,
    temperatureC: arg0.temperatureC,
    wx: arg0.windSpeedMs * Math.sin(windAz),
    wy: arg0.windSpeedMs * Math.cos(windAz),
    cosAz: Math.cos(az),
    sinAz: Math.sin(az),
    propellant: prop,
    burnTime: burnTime,
    burnTimeEff: arg0.burnFraction * burnTime,
    burnoutMass: spec.massKg - arg0.burnFraction * prop,
    mdot: mdot,
    thrust: mdot * 9.80665 * (spec.ispS ?? 0),
    depressed: arg0.profile === 'depressed',
    fixedCosEl: Math.cos(el),
    fixedSinEl: Math.sin(el),
    guided: arg0.guided,
    glide: arg0.glide === true,
    burstHeightM: arg0.burstHeightM,
    targetX: arg0.target.x,
    targetY: arg0.target.y,
    targetZ: arg0.target.z,
    impactAngleDeg: arg0.impactAngleDeg,
    isBomb: spec.kind === 'bomb'
  };
}
F[412] = function (meta) { return buildProjectile; };
F[415] = function (meta) {
  return function (a, b, t) {
    return {
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
      z: a.z + (b.z - a.z) * t,
      vx: a.vx + (b.vx - a.vx) * t,
      vy: a.vy + (b.vy - a.vy) * t,
      vz: a.vz + (b.vz - a.vz) * t,
      massKg: a.massKg + (b.massKg - a.massKg) * t
    };
  };
};
F[416] = function (meta) {
  return function (t, st) {
    return { t: t, x: st.x, y: st.y, z: st.z, vx: st.vx, vy: st.vy, vz: st.vz, massKg: st.massKg };
  };
};
function integrateTrajectory(arg0) {
  const dtBase = Math.max(arg0.dt, 0.001);
  const adaptive = arg0.adaptive ?? true;
  const maxTime = arg0.maxTimeS ?? 2000;
  const warnings = [];
  const spec = buildProjectile(arg0);
  const buf = { k1: F[410]()(), k2: null, k3: null, k4: null, atm: { temperatureK: 0, pressurePa: 0, densityKgM3: 0, soundSpeedMs: 0 } };
  // careful buffering: each k object has derivative fields
  buf.k1 = { vx: 0, vy: 0, vz: 0, ax: 0, ay: 0, az: 0, dm: 0 };
  buf.k2 = { vx: 0, vy: 0, vz: 0, ax: 0, ay: 0, az: 0, dm: 0 };
  buf.k3 = { vx: 0, vy: 0, vz: 0, ax: 0, ay: 0, az: 0, dm: 0 };
  buf.k4 = { vx: 0, vy: 0, vz: 0, ax: 0, ay: 0, az: 0, dm: 0 };
  let state = { x: arg0.start.x, y: arg0.start.y, z: arg0.start.z, vx: 0, vy: 0, vz: 0, massKg: arg0.spec.massKg };
  if (arg0.spec.kind === 'bomb') {
    const heading = arg0.releaseHeadingDeg !== undefined
      ? (90 - arg0.releaseHeadingDeg) * Math.PI / 180
      : Math.atan2(arg0.target.y - arg0.start.y, arg0.target.x - arg0.start.x);
    const v0 = arg0.releaseSpeedMs ?? 250;
    state.vx = v0 * Math.cos(heading);
    state.vy = v0 * Math.sin(heading);
  }
  let next = { x: state.x, y: state.y, z: state.z, vx: state.vx, vy: state.vy, vz: state.vz, massKg: state.massKg };
  let t = 0;
  let apogeeM = state.z;
  let burnout = undefined;
  let burst = undefined;
  let burstTime = 0;
  while (t < maxTime) {
    const burning = spec.burnTimeEff > 0 && t < spec.burnTimeEff;
    const nearGround = state.z < 2000 || (state.vz < 0 && state.z < 20000);
    let h;
    if (!adaptive) {
      h = dtBase;
    } else {
      const cap = (burning || nearGround) ? 0.02 : 0.1;
      h = Math.min(dtBase, cap);
    }
    rk4Step(spec, state, t, h, next, buf);
    const tNext = t + h;
    if (burnout === undefined && spec.burnTimeEff > 0 && tNext >= spec.burnTimeEff) {
      const frac = (spec.burnTimeEff - t) / h;
      const atBurn = F[415]({})(state, next, clamp3(frac, 0, 1));
      burnout = { t: spec.burnTimeEff, z: atBurn.z, speedMs: Math.sqrt(atBurn.vx * atBurn.vx + atBurn.vy * atBurn.vy + atBurn.vz * atBurn.vz) };
    }
    if (burst === undefined && arg0.burstHeightM > 0 && next.z <= arg0.burstHeightM && next.vz < 0) {
      const dz = state.z - next.z;
      const f = dz > 1e-9 ? (state.z - arg0.burstHeightM) / dz : 1;
      const fc = clamp3(f, 0, 1);
      burst = { x: state.x + (next.x - state.x) * fc, y: state.y + (next.y - state.y) * fc, z: state.z + (next.z - state.z) * fc,
                vx: state.vx + (next.vx - state.vx) * fc, vy: state.vy + (next.vy - state.vy) * fc, vz: state.vz + (next.vz - state.vz) * fc,
                massKg: state.massKg + (next.massKg - state.massKg) * fc };
      burstTime = t + h * fc;
    }
    const tmp = state; state = next; next = tmp;
    t = tNext;
    if (state.z > apogeeM) apogeeM = state.z;
    if (state.z <= 0 && t > 0.5) break;
    if (!Number.isFinite(state.x) || !Number.isFinite(state.z) || !Number.isFinite(state.y)) {
      warnings.push('trajectory diverged');
      break;
    }
  }
  const prev = next; // old state buffer: loc9
  const reachedGround = state.z <= 1e-6;
  if (!reachedGround) warnings.push('trajectory did not reach the ground before the time cap');
  let finalState = state;
  if (reachedGround && prev.z > 0 && state.z < 0) {
    const f = prev.z / (prev.z - state.z);
    const fc = clamp3(f, 0, 1);
    finalState = { x: prev.x + (state.x - prev.x) * fc, y: prev.y + (state.y - prev.y) * fc, z: prev.z + (state.z - prev.z) * fc,
                   vx: prev.vx + (state.vx - prev.vx) * fc, vy: prev.vy + (state.vy - prev.vy) * fc, vz: prev.vz + (state.vz - prev.vz) * fc,
                   massKg: prev.massKg + (state.massKg - prev.massKg) * fc };
    finalState.z = 0;
  }
  const rangeM = Math.hypot(finalState.x - arg0.start.x, finalState.y - arg0.start.y);
  const snap = (tt, st) => ({ t: tt, x: st.x, y: st.y, z: st.z, vx: st.vx, vy: st.vy, vz: st.vz, massKg: st.massKg });
  const burstObj = burst !== undefined ? burst : finalState;
  const res = {
    impact: snap(t, finalState),
    burst: snap(burst !== undefined ? burstTime : t, burstObj),
    apogeeM: apogeeM
  };
  if (burnout) res.burnout = burnout;
  res.rangeM = rangeM;
  res.reachedGround = reachedGround;
  res.burnFraction = arg0.burnFraction;
  res.warnings = warnings;
  return res;
}
F[417] = function (meta) { return integrateTrajectory; };
F[418] = function (meta) {
  return function (arg0, arg1, arg2) {
    if (arg2 === undefined) arg2 = meta.closure[0].v; // default dt constant root394 likely 0.02?
    const target = { x: arg0.impact.x, y: arg0.impact.y, z: 0 };
    const args = {};
    for (const k in arg0) args[k] = arg0[k];
    args.burnFraction = arg1;
    args.dt = arg2;
    args.target = target;
    args.adaptive = false;
    return integrateTrajectory(args).rangeM;
  };
};

// --- blast scaling / overpressure models (fn237, 247-276, 281) ---
let _BC = null;
function blastConsts() {
  if (_BC) return _BC;
  const rc = globalThis.__ROOTCELLS;
  _BC = {
    Fe: rc[295].v, Ne: rc[296].v, rConst: rc[294].v, De: rc[285].v,
    lbkg: rc[287].v, psi: rc[293].v,
    ho: rc[297].v, om: rc[298].v,
    go: rc[299].v, xo: rc[300].v, yo: rc[301].v, Mo: rc[302].v,
    vo: rc[303].v, bo: rc[304].v,
    atm: rc[305].v, sound: rc[306].v,
    zo: rc[307].v, Ko: rc[308].v, Oo: rc[309].v, Go: rc[310].v
  };
  return _BC;
}
function grCalc(flag, y) {
  const K = blastConsts();
  const e = -0.756579301809 + 1.35034249993 * y;
  return Math.pow(10, horner(flag ? K.ho : K.om, e));
}
function yrCalc(flag, val) {
  const K = blastConsts();
  const c = clamp3(val, K.Fe, K.Ne);
  let res = grCalc(flag, Math.log10(c * K.rConst)) * K.De;
  if (val < K.Fe) res *= Math.pow(K.Fe / val, 3);
  else if (val > K.Ne) res *= K.Ne / val;
  return res;
}
F[244] = function (meta) { return grCalc; };
F[254] = function (meta) { return yrCalc; };
F[255] = function (meta) { return function (v) { return yrCalc(false, v); }; };
F[256] = function (meta) { return function (v) { return yrCalc(true, v); }; };
F[237] = function (meta) { return function (x) { return 72 * Math.pow(x, 0.4); }; };

function heCalc(flag, val) {
  const K = blastConsts();
  const lo = yrCalc(flag, K.Fe), hi = yrCalc(flag, K.Ne);
  if (val >= lo) return K.Fe;
  if (val <= hi) return K.Ne;
  let a = Math.log(K.Fe), b = Math.log(K.Ne);
  for (let i = 0; i < 24; i++) {
    const mid = 0.5 * (a + b);
    if (yrCalc(flag, Math.exp(mid)) > val) a = mid; else b = mid;
  }
  return Math.exp(0.5 * (a + b));
}
F[276] = function (meta) { return heCalc; };

function vrCalc(x) { const K = blastConsts(); return x / K.atm + 1; }
function onCalc(x) {
  const K = blastConsts();
  const v = x / K.atm + 1;
  const l1 = 1e-12 * Math.pow(v, 6);
  const l2 = Math.log(v) - (0.47 * l1) / (100 + l1);
  return 1.402 - (0.00034 * Math.pow(l2, 4)) / (1 + 2.22e-5 * Math.pow(l2, 6));
}
F[258] = function (meta) { return vrCalc; };
F[259] = function (meta) { return onCalc; };
function snCalc(x) {
  const vr = vrCalc(x), on = onCalc(x);
  return (1 + ((on + 1) / (on - 1)) * vr) / (5.975 + vr);
}
F[260] = function (meta) { return snCalc; };
function koCalc(x) {
  return 2 + ((onCalc(x) + 1) * (snCalc(x) - 1)) / 2;
}
F[261] = function (meta) { return koCalc; };
function foCalc(x) { return (0.5 * x) * (snCalc(x) - 1); }
F[269] = function (meta) { return foCalc; };
function noCalc(x) {
  const K = blastConsts();
  const o = onCalc(x);
  const l1 = 1 + ((o + 1) / (2 * o)) * (x / K.atm);
  return Math.sqrt(l1) * K.sound;
}
F[270] = function (meta) { return noCalc; };

// hazard curve table helpers (fn247, 249, 250)
function findRow(tbl, x) {
  for (let i = 0; i < tbl.length; i++) {
    const r = tbl[i];
    if (x < r.max) return r;
  }
  return undefined;
}
function soCalc(flag, x) {
  const K = blastConsts();
  const tbl = flag ? K.yo : K.Mo;
  const row = findRow(tbl, x);
  return Math.pow(10, horner(row.c, row.k0 + row.k1 * x));
}
F[249] = function (meta) { return soCalc; };
function woCalc(flag, x) {
  const K = blastConsts();
  if (x < -0.34) return Math.pow(10, flag ? -0.725 : -0.824);
  const row = findRow(flag ? K.go : K.xo, x);
  return Math.pow(10, horner(row.c, row.k0 + row.k1 * x));
}
F[247] = function (meta) { return woCalc; };
function ioCalc(flag, x) {
  const K = blastConsts();
  const tbl = flag ? K.vo : K.bo;
  const c1 = flag ? -0.755684472698 : -0.80501734056;
  const c2 = flag ? 1.37784223635 : 1.37407043777;
  return Math.pow(10, horner(tbl, c1 + c2 * x));
}
F[250] = function (meta) { return ioCalc; };

function xrCalc(flag, yieldKg, range) {
  const K = blastConsts();
  const loc0 = yieldKg / K.lbkg;
  const loc1 = Math.cbrt(loc0);
  const loc2 = range / Math.cbrt(yieldKg);
  let loc3 = loc2, loc4 = 1;
  if (loc2 < K.Fe) {
    loc3 = K.Fe;
    loc4 = Math.pow(K.Fe / loc2, 3);
  } else if (loc2 > K.Ne) {
    loc3 = K.Ne;
    loc4 = K.Ne / loc2;
  }
  const loc5 = loc3 * K.rConst;
  const loc6 = Math.log10(loc5);
  return {
    overpressurePa: (grCalc(flag, loc6) * K.De) * loc4,
    impulsePaS: ((soCalc(flag, loc6) * loc1) * K.psi) * loc4,
    durationS: (woCalc(flag, loc6) * loc1) / 1000,
    arrivalS: (ioCalc(flag, loc6) * loc1) / 1000
  };
}
F[251] = function (meta) { return xrCalc; };
F[252] = function (meta) { return function (y, r) { return xrCalc(true, y, r); }; };
F[253] = function (meta) { return function (y, r) { return xrCalc(false, y, r); }; };

function atCalc(x) {
  const loc0 = Math.max(x, 0.01);
  const s = loc0 / 445.42;
  const loc1 = Math.sqrt(Math.log(s + 3 * Math.exp(-Math.sqrt(s) / 3)));
  return 304000000000 / Math.pow(loc0, 3) + 1130000000 / Math.pow(loc0, 2) + 7900000 / (loc0 * loc1);
}
F[257] = function (meta) { return atCalc; };
function cnCalc(range, yieldMt, height) {
  const c = Math.cbrt(yieldMt);
  return Math.hypot(range / c, height / c);
}
F[262] = function (meta) { return cnCalc; };
function toCalc(range, yieldMt, height) {
  const loc0 = atCalc(cnCalc(range, yieldMt, height));
  const loc1 = 340 / Math.pow(loc0, 0.55);
  const loc2 = 1 / (7782 * Math.pow(loc0, 0.7) + 0.9);
  return Math.atan(1 / (loc1 + loc2));
}
F[263] = function (meta) { return toCalc; };
function poCalc(range, yieldMt, height) {
  const loc0 = atCalc(cnCalc(range, yieldMt, height));
  const loc1 = 340 / Math.pow(loc0, 0.55);
  const loc2 = 1 / (7473 * Math.sqrt(loc0) + 6.6);
  const loc3 = 1 / (647 * Math.pow(loc0, 0.8) + loc2);
  return Math.atan(1 / (loc1 + loc3));
}
F[264] = function (meta) { return poCalc; };
function doCalc(range, yieldMt, height) {
  const loc0 = Math.max(range / Math.cbrt(yieldMt), 0.001);
  const loc1 = height / Math.cbrt(yieldMt);
  const loc2 = (Math.atan2(loc1, loc0) - toCalc(range, yieldMt, height)) / poCalc(range, yieldMt, height);
  const loc3 = clamp3(loc2, -1, 1);
  return 0.5 * (Math.sin(0.5 * Math.PI * loc3) + 1);
}
F[265] = function (meta) { return doCalc; };
function lnCalc(range, yieldMt, height) {
  const loc0 = Math.max(range / Math.cbrt(yieldMt), 0.001);
  const loc1 = height / Math.cbrt(yieldMt);
  const loc2 = Math.atan2(loc1, loc0);
  const loc3 = Math.min(3.7 - 0.94 * Math.log(loc0), 0.7);
  const loc4 = 0.77 * Math.log(loc0) - 3.8 - 18 / loc0;
  const loc5 = Math.max(loc3, loc4);
  return atCalc(loc0 / Math.cbrt(2)) / (1 - loc5 * Math.sin(loc2));
}
F[266] = function (meta) { return lnCalc; };
function znCalc(range, yieldMt, height) {
  const loc0 = Math.max(range / Math.cbrt(yieldMt), 0.001);
  const loc1 = height / Math.cbrt(yieldMt);
  const loc2 = Math.atan2(loc1, loc0);
  const loc3 = atCalc(cnCalc(range, yieldMt, height));
  const loc4 = koCalc(loc3);
  const loc5 = loc3 / 75842;
  const loc6 = (Math.pow(loc5, 6) * (1.2 + 0.07 * Math.sqrt(loc5))) / (Math.pow(loc5, 6) + 1);
  return loc3 * (((loc4 - 2) * Math.pow(Math.sin(loc2), loc6)) + 2);
}
F[267] = function (meta) { return znCalc; };
function knCalc(range, height, yieldKg) {
  const loc0 = yieldKg / 1000000;
  const loc1 = Math.max(range, 0.001);
  const loc2 = Math.atan2(height, loc1);
  const loc3 = doCalc(loc1, loc0, height);
  let loc4;
  if (loc3 >= 1) loc4 = znCalc(loc1, loc0, height);
  else if (loc3 <= 0) loc4 = lnCalc(loc1, loc0, height);
  else loc4 = znCalc(loc1, loc0, height) * loc3 + lnCalc(loc1, loc0, height) * (1 - loc3);
  const loc5 = (0.5 * loc4) * (1 - snCalc(loc4)) * (1 - loc3 * Math.pow(Math.sin(loc2), 2));
  return { overpressurePa: loc4, dynamicPressurePa: loc5, sigma: loc3, alpha: loc2 };
}
F[268] = function (meta) { return knCalc; };
function loCalc(height, yieldKg) {
  if (!(yieldKg > 0)) return 0;
  const loc0 = yieldKg / 1000000;
  const loc1 = 72 * Math.pow(loc0, 0.4);
  if (loc1 > 0) return clamp3(1 - Math.max(height, 0) / loc1, 0, 1);
  return 0;
}
F[275] = function (meta) { return loCalc; };

function uoCalc(x) {
  if (x < 0.001) return 0.5 - x / 6 + x * x / 24;
  return (x - 1 + Math.exp(-x)) / (x * x);
}
function roCalc(impulse, overpressure, duration) {
  if (!(overpressure > 0) || !(duration > 0) || !(impulse > 0)) return 0;
  const loc0 = overpressure * duration * 0.5;
  if (impulse >= loc0) return 0;
  let loc1 = 1e-6, loc2 = 1000;
  for (let i = 0; i < 40; i++) {
    const loc4 = Math.sqrt(loc1 * loc2);
    if (overpressure * duration * uoCalc(loc4) > impulse) loc1 = loc4;
    else loc2 = loc4;
  }
  return Math.sqrt(loc1 * loc2);
}
F[272] = function (meta) { return roCalc; };

function brCalc(p0, tScale, decay, t) {
  if (t <= 0) return p0;
  if (t >= tScale) return 0;
  const ratio = t / tScale;
  return p0 * (1 - ratio) * Math.exp(-decay * ratio);
}
F[273] = function (meta) { return brCalc; };
F[274] = function (meta) { return function (a, b, c, d) { return brCalc(a, b, c, d); }; };

function wrCalc(arg0) {
  const yieldKg = arg0.yieldKgTnt, heightM = arg0.heightM, groundRangeM = arg0.groundRangeM, kind = arg0.kind;
  const gr = Math.max(groundRangeM, 0), hz = Math.max(heightM, 0);
  const slant = Math.max(Math.hypot(gr, hz), 1);
  const w13 = Math.cbrt(Math.max(yieldKg, 1e-9));
  let op, dp, imp, dur, contact = 0;
  if (kind === 'conventional') {
    const conv = (hz / w13 < 0.5) ? xrCalc(true, yieldKg, gr) : xrCalc(false, yieldKg, slant);
    op = conv.overpressurePa;
    imp = conv.impulsePaS;
    dur = conv.durationS;
    dp = foCalc(op);
  } else {
    contact = loCalc(hz, yieldKg);
    const atH = knCalc(gr, hz, yieldKg);
    const gnd = contact > 0 ? knCalc(gr, 0, yieldKg) : atH;
    op = atH.overpressurePa + (gnd.overpressurePa - atH.overpressurePa) * contact;
    dp = atH.dynamicPressurePa + (gnd.dynamicPressurePa - atH.dynamicPressurePa) * contact;
    if (contact <= 0) {
      const c0 = xrCalc(false, yieldKg, heCalc(false, op) * w13);
      imp = c0.impulsePaS;
      dur = c0.durationS;
    } else if (contact >= 1) {
      const c1 = xrCalc(true, yieldKg, heCalc(true, op) * w13);
      imp = c1.impulsePaS;
      dur = c1.durationS;
    } else {
      const c0 = xrCalc(false, yieldKg, heCalc(false, op) * w13);
      const c1 = xrCalc(true, yieldKg, heCalc(true, op) * w13);
      imp = c0.impulsePaS + (c1.impulsePaS - c0.impulsePaS) * contact;
      dur = c0.durationS + (c1.durationS - c0.durationS) * contact;
    }
  }
  const rain = clamp3(arg0.rainMmH ?? 0, 0, 50);
  const rainFactor = 1 - 0.15 * Math.min(rain / 10, 1);
  const air = clamp3(arg0.airCoupling ?? 1, 0, 1);
  const urban = clamp3(arg0.urbanFactor ?? 1, 0, 2);
  const mult = (rainFactor * air) * urban;
  const K = blastConsts();
  op = clamp3(op * mult, K.zo, K.Ko);
  dp = Math.max(dp * mult, 0);
  imp = Math.max(imp * mult, 0);
  dur = clamp3(dur, K.Oo, K.Go);
  const shockV = noCalc(op);
  const decayB = roCalc(imp, op, dur);
  return {
    overpressurePa: op,
    dynamicPressurePa: dp,
    impulsePaS: imp,
    arrivalS: slant / shockV,
    durationS: dur,
    shockVelocityMs: shockV,
    decayB: decayB,
    contactFraction: contact,
    overpressureAt: function (t) { return brCalc(op, dur, decayB, t); },
    dynamicPressureAt: function (t) { return brCalc(dp, dur, decayB, t); }
  };
}
F[281] = function (meta) { return wrCalc; };

// --- yield / blast scaling helpers (fn235-242, 365-366, 214, 294-296, 372-374, 334, 287, 489) ---
function vtProp(yieldKt, prop) {
  const rc = globalThis.__ROOTCELLS;
  const table = rc[288].v;
  const y = clamp3(yieldKt, rc[289].v, rc[290].v);
  if (y <= rc[289].v) return table[0][prop];
  if (y >= rc[290].v) return table[table.length - 1][prop];
  const ly = Math.log10(y);
  for (let i = 1; i < table.length; i++) {
    const hi = table[i];
    if (y > hi.yieldKt) continue;
    const lo = table[i - 1];
    const t = (ly - Math.log10(lo.yieldKt)) / (Math.log10(hi.yieldKt) - Math.log10(lo.yieldKt));
    const a = lo[prop], b = hi[prop];
    return a + (b - a) * t;
  }
  return table[table.length - 1][prop];
}
function vtCalc(yieldKt, getter) {
  const rc = globalThis.__ROOTCELLS;
  const table = rc[288].v;
  const y = clamp3(yieldKt, rc[289].v, rc[290].v);
  if (y <= rc[289].v) return getter(table[0]);
  if (y >= rc[290].v) return getter(table[table.length - 1]);
  const ly = Math.log10(y);
  for (let i = 1; i < table.length; i++) {
    const hi = table[i];
    if (y > hi.yieldKt) continue;
    const lo = table[i - 1];
    const t = (ly - Math.log10(lo.yieldKt)) / (Math.log10(hi.yieldKt) - Math.log10(lo.yieldKt));
    const a = getter(lo), b = getter(hi);
    return a + (b - a) * t;
  }
  return getter(table[table.length - 1]);
}
F[235] = function (meta) { return vtCalc; };
F[236] = function (meta) { return function (x) { return 220 * Math.cbrt(x); }; };
function gssCalc(h, y) {
  if (h > 0) return 0.2 * clamp3(1 - h / (220 * Math.cbrt(y)), 0, 1);
  return 0.2;
}
F[238] = function (meta) { return gssCalc; };
F[242] = function (meta) {
  return function (yieldKt, heightM) {
    if (!(yieldKt > 0)) throw new RangeError('yield must be > 0 kt, got ' + yieldKt);
    const loc0 = vtProp(yieldKt, 'thermal');
    const loc1 = vtProp(yieldKt, 'prompt');
    const loc2 = vtProp(yieldKt, 'delayed');
    const loc3 = 1 - loc0 - loc1 - loc2;
    const loc4 = gssCalc(heightM, yieldKt);
    const loc5 = loc3 * loc4;
    const loc6 = loc3 - loc5;
    const loc7 = (loc0 * (0.1 / 0.2)) * loc4;
    const loc8 = loc0 - loc7;
    const loc9 = loc2 + loc7;
    const loc10 = yieldKt * globalThis.__ROOTCELLS[282].v;
    const optH = 220 * Math.cbrt(yieldKt);
    const fireR = 72 * Math.pow(yieldKt, 0.4);
    return {
      yieldKt: yieldKt,
      heightM: heightM,
      groundShockShare: loc4,
      blast: loc3,
      airBlast: loc6,
      groundShock: loc5,
      thermal: loc8,
      prompt: loc1,
      delayed: loc9,
      optimalHeightM: optH,
      fireballRadiusM: fireR,
      totalJ: loc10,
      airBlastJ: loc6 * loc10,
      groundShockJ: loc5 * loc10,
      thermalJ: loc8 * loc10,
      promptJ: loc1 * loc10,
      delayedJ: loc9 * loc10
    };
  };
};
function yieldEntry(y, h) {
  if (!(y > 0)) throw new RangeError('yield must be > 0 kt, got ' + y);
  const loc0 = vtProp(y, 'thermal'), loc1 = vtProp(y, 'prompt'), loc2 = vtProp(y, 'delayed');
  const loc3 = 1 - loc0 - loc1 - loc2;
  const loc4 = gssCalc(h, y);
  const loc5 = loc3 * loc4, loc6 = loc3 - loc5;
  const loc7 = (loc0 * (0.1 / 0.2)) * loc4;
  const loc8 = loc0 - loc7, loc9 = loc2 + loc7;
  const loc10 = y * globalThis.__ROOTCELLS[282].v;
  const optH = 220 * Math.cbrt(y), fireR = 72 * Math.pow(y, 0.4);
  return {
    yieldKt: y, heightM: h, groundShockShare: loc4, blast: loc3, airBlast: loc6,
    groundShock: loc5, thermal: loc8, prompt: loc1, delayed: loc9,
    optimalHeightM: optH, fireballRadiusM: fireR, totalJ: loc10,
    airBlastJ: loc6 * loc10, groundShockJ: loc5 * loc10, thermalJ: loc8 * loc10,
    promptJ: loc1 * loc10, delayedJ: loc9 * loc10
  };
}
F[242] = function (meta) { return yieldEntry; };
F[334] = function (meta) {
  return function (arg0) {
    const fireR = yieldEntry(arg0.yieldKt, arg0.heightM).fireballRadiusM;
    return Math.max(Math.hypot(Math.max(arg0.groundRangeM, 0), Math.max(arg0.heightM, 0)), fireR, 1);
  };
};

// weather stability curves (fn365 jr, fn366 hs)
const JR_COEF = { A: 0.22, B: 0.16, C: 0.11, D: 0.08, E: 0.06, F: 0.04 };
function jrCalc(key, v) {
  const x = Math.max(v, 1);
  const c = JR_COEF[key];
  if (c === undefined) return undefined;
  return c * x * Math.pow(1 + 0.0001 * x, -0.5);
}
function hsCalc(key, v) {
  const x = Math.max(v, 1);
  if (key === 'A') return 0.2 * x;
  if (key === 'B') return 0.12 * x;
  if (key === 'C') return (0.08 * x) * Math.pow(1 + 0.0002 * x, -0.5);
  if (key === 'D') return (0.06 * x) * Math.pow(1 + 0.0015 * x, -0.5);
  if (key === 'E') return (0.03 * x) * Math.pow(1 + 0.0003 * x, -1);
  if (key === 'F') return (0.016 * x) * Math.pow(1 + 0.0003 * x, -1);
  return undefined;
}
F[365] = function (meta) { return jrCalc; };
F[366] = function (meta) { return hsCalc; };
// table interpolation fn214 it
function interpTable(x, arr) {
  if (arr.length === 0) return 0;
  const first = arr[0];
  if (x <= first[0]) return first[1];
  const last = arr[arr.length - 1];
  if (x >= last[0]) return last[1];
  for (let i = 1; i < arr.length; i++) {
    const hi = arr[i];
    if (x > hi[0]) continue;
    const lo = arr[i - 1];
    const a = lo[1], b = hi[1];
    return a + (b - a) * ((x - lo[0]) / (hi[0] - lo[0]));
  }
  return last[1];
}
F[214] = function (meta) { return interpTable; };
F[489] = function (meta) { return function (i) { return globalThis.__ROOTCELLS[412].v[i]; }; };
F[294] = function (meta) {
  return function (x, care) {
    if (care === undefined) care = 'none';
    if (x > 0) return interpTable(x, globalThis.__ROOTCELLS[318].v[care]);
    return 0;
  };
};
const GN_TABLE = [[0, 0], [1, 0.1], [2, 0.5], [6, 0.9], [8, 1]];
F[295] = function (meta) { return function (x) { return interpTable(x, GN_TABLE); }; };
F[296] = function (meta) {
  return function () {
    let p = 1;
    for (let i = 0; i < arguments.length; i++) p = p * (1 - clamp3(arguments[i], 0, 1));
    return 1 - p;
  };
};
function xsCalc(x) { return Math.pow(Math.max(x, 10) / globalThis.__ROOTCELLS[368].v, -1.2); }
function msCalc(a, b) { return (globalThis.__ROOTCELLS[369].v * a) * xsCalc(b); }
function trCalc(a, b) { return msCalc(a, b) / globalThis.__ROOTCELLS[370].v; }
F[372] = function (meta) { return xsCalc; };
F[373] = function (meta) { return msCalc; };
F[374] = function (meta) { return trCalc; };
F[287] = function (meta) {
  return function (v) {
    const lv = globalThis.__ROOTCELLS[313].v;
    if (v >= lv.fourth) return 4;
    if (v >= lv.third) return 3;
    if (v >= lv.second) return 2;
    if (v >= lv.first) return 1;
    return 0;
  };
};

// --- plume / dispersal model (fn367-380, fn430) ---
function vrStability(stab) {
  if (stab === 'A' || stab === 'B') return 1500;
  if (stab === 'E' || stab === 'F') return 300;
  return 800;
}
F[367] = function (meta) { return vrStability; };
const STAB_TABLE = [[0.1, 1500], [1, 2500], [10, 5000], [100, 8000], [1000, 11500], [15000, 21000]];
function sCalc(y) {
  const tbl = STAB_TABLE;
  const v = Math.max(y, tbl[0][0]);
  if (v >= tbl[tbl.length - 1][0]) return tbl[tbl.length - 1][1];
  for (let i = 1; i < tbl.length; i++) {
    const p = tbl[i];
    if (v > p[0]) continue;
    const q = tbl[i - 1];
    const t = Math.log(v / q[0]) / Math.log(p[0] / q[0]);
    return q[1] + t * (p[1] - q[1]);
  }
  return tbl[tbl.length - 1][1];
}
F[368] = function (meta) { return sCalc; };
F[369] = function (meta) { return function (a, b) { return a.height_m - b.height_m; }; };
function yrWind(profile, height, windSpeed, stability) {
  if (stability === undefined) stability = 'D';
  const h = Math.max(height, 10);
  if (profile === undefined || profile.length <= 0) return Math.max(windSpeed, 0.1);
  const prof = [...profile].sort((a, b) => a.height_m - b.height_m);
  if (h <= prof[0].height_m) return Math.max(prof[0].speed_ms, 0.1);
  for (let i = 1; i < prof.length; i++) {
    const hi = prof[i];
    if (h > hi.height_m) continue;
    const lo = prof[i - 1];
    const frac = (h - lo.height_m) / Math.max(hi.height_m - lo.height_m, 1e-9);
    return Math.max(lo.speed_ms + frac * (hi.speed_ms - lo.speed_ms), 0.1);
  }
  return Math.max(prof[prof.length - 1].speed_ms, 0.1);
}
F[370] = function (meta) { return yrWind; };
function gsCalc(yieldKt, windSpeed, stability, mixH) {
  if (stability === undefined) stability = 'D';
  const loc4 = Math.max(yieldKt, 0.01);
  const loc5 = Math.max(windSpeed, 0.5);
  const loc6 = 4800 * Math.pow(loc4, 0.75);
  const loc7 = ((1.6 * Math.cbrt(loc6)) * Math.pow(10000, 2 / 3)) / loc5;
  const loc8 = 2.6 * Math.cbrt(loc6 / (loc5 * 0.02));
  const loc9 = (stability === 'E' || stability === 'F') ? loc8 : loc7;
  const mh = mixH != null ? mixH : vrStability(stability);
  const loc10 = Math.min(mh, 20000);
  return Math.max(300, Math.min(loc9, loc10));
}
F[371] = function (meta) { return gsCalc; };
function bsCalc(precip, mmH) {
  if (precip !== 'rain' && precip !== 'snow') return 0;
  const loc0 = Math.max(mmH != null ? mmH : 0, 0);
  if (precip === 'snow') return (0.0001 * 0.3) * Math.pow(loc0, 0.8);
  return 0.0001 * Math.pow(loc0, 0.8);
}
F[376] = function (meta) { return bsCalc; };
function wsCalc(x, h) {
  const loc0 = 1 - Math.sqrt(clamp3(x, 1, 500) / 500);
  return 300 + (h - 300) * loc0;
}
F[377] = function (meta) { return wsCalc; };
F[378] = function (meta) { return function (x) { return x.speed_ms; }; };
function wtCalc(arg0, arg1) {
  const windProfile = arg1.windProfile;
  const speeds = [arg1.windSpeedMs];
  if (windProfile != null) { const m = windProfile.map(x => x.speed_ms); for (const v of m) speeds.push(v); }
  speeds.push(0.5);
  const loc0 = Math.max(...speeds);
  const loc1 = arg1.stability;
  const loc2 = arg1.mixingHeightM != null ? arg1.mixingHeightM : vrStability(loc1);
  const loc3 = loc2 / 2.15;
  const maxDown = arg1.maxDownwindM != null ? arg1.maxDownwindM : 300000;
  const timeS = arg1.timeS === undefined ? (1 / 0) : arg1.timeS;
  const loc4 = Math.min(maxDown, loc0 * timeS);
  const loc5 = arg1.stepM != null ? arg1.stepM : 100;
  let loc6;
  if (arg1.stabilizationM != null) loc6 = arg1.stabilizationM;
  else if (arg1.windProfile === undefined) loc6 = sCalc(arg0.yieldKt);
  else loc6 = gsCalc(arg0.yieldKt, arg1.windSpeedMs, loc1, loc2);
  const loc7 = bsCalc(arg1.precipitation, arg1.precipitationMmH);
  const loc8 = Math.floor(loc4 / loc5) + 1;
  const loc9 = new Float64Array(loc8);
  const loc10 = new Array(loc8);
  const loc11 = new Float64Array(loc8);
  const loc12 = new Float64Array(loc8);
  const loc13 = new Float64Array(loc8);
  const loc14 = 1 / Math.sqrt(2 * Math.PI);
  for (let i = 0; i < loc8; i++) {
    const x = i * loc5;
    loc10[i] = x;
    const loc17 = Math.min(hsCalc(loc1, x), loc3);
    const loc18 = jrCalc(loc1, x);
    loc11[i] = 1 / loc17;
    loc12[i] = 1 / (2 * loc17 * loc17);
    loc13[i] = loc14 / (loc5 * loc18);
  }
  const loc19 = loc7 / loc0;
  for (const bin of arg0.bins) {
    const loc21 = wsCalc(bin.dUm, loc6);
    const loc22 = yrWind(arg1.windProfile, loc21, arg1.windSpeedMs, loc1);
    const loc23 = bin.vS / loc22;
    let act = bin.activityBq;
    for (let i = 0; i < loc8; i++) {
      const dz = loc21 - loc23 * (i * loc5);
      const loc27 = dz > 0 ? Math.exp(-(dz * dz) * loc12[i]) : 1;
      const loc28 = ((loc23 * loc27) * loc11[i]) + loc19;
      const loc29 = act * (-Math.expm1((-loc28) * loc5));
      loc9[i] = loc9[i] + loc29 * loc13[i];
      act = act - loc29;
      if (act <= 0) break;
    }
  }
  return { x: loc10, d: Array.from(loc9) };
}
F[379] = function (meta) { return wtCalc; };
function nrCalc(arg0, threshold, scale) {
  const xs = arg0.x, ds = arg0.d;
  let i = xs.length - 1;
  while (i >= 0) {
    const v = trCalc(ds[i], scale);
    if (v < threshold) { i--; continue; }
    if (i === xs.length - 1) return xs[i];
    const v2 = trCalc(ds[i + 1], scale);
    if (v2 >= threshold) { i--; continue; }
    const f = (v - threshold) / Math.max(v - v2, 1e-12);
    return xs[i] + f * (xs[i + 1] - xs[i]);
  }
  return 0;
}
F[380] = function (meta) { return nrCalc; };
function crCalc(arg0, arg1, arg2, arg3) {
  const w = arg1.weather;
  const cfg = {
    windSpeedMs: w.wind_speed_ms,
    stability: arg2
  };
  if (w.mixing_height_m !== undefined) cfg.mixingHeightM = w.mixing_height_m;
  if (w.wind_profile !== undefined) cfg.windProfile = w.wind_profile;
  cfg.precipitation = w.precipitation;
  cfg.precipitationMmH = w.precipitation_mm_h;
  cfg.maxDownwindM = 300000 + 20000 * Math.cbrt(arg3);
  const loc1 = wtCalc(arg0, { ...cfg, timeS: 3600 });
  const loc2 = wtCalc(arg0, { ...cfg, timeS: 86400 });
  return {
    localFraction: arg0.localFraction,
    hotline1hRPerHM: nrCalc(loc1, 1, 3600) / 1000,
    hotline24hRPerHM: nrCalc(loc2, 1, 86400) / 1000,
    depositBq: arg0.depositBq
  };
}
F[430] = function (meta) { return crCalc; };

// --- fire sources / ignition probability (fn328 zi, fn329 zr) ---
function ziCalc(buildings, ctx) {
  const cache = globalThis.__ROOTCELLS[346].v;
  const ent = cache.get(ctx);
  if (ent !== undefined && ent.buildings === buildings) return ent.sources;
  const sources = [];
  const bmap = ctx.buildings;
  for (const b of buildings) {
    const bs = bmap.get(b.id);
    if (bs !== undefined) {
      if (bs.ignited && bs.fireKill > 0 && b.heightM > 0) {
        sources.push({ x: b.x, y: b.y, radius: b.radiusM + 80, kill: bs.fireKill });
      }
      if (ctx.firestorm && bs.inFirestorm) {
        sources.push({ x: b.x, y: b.y, radius: 600, kill: 0.55 });
      }
    }
  }
  cache.set(ctx, { buildings: buildings, sources: sources });
  return sources;
}
F[328] = function (meta) { return ziCalc; };
function zrCalc(x, y, buildings, ctx) {
  let max = 0;
  for (const src of ziCalc(buildings, ctx)) {
    const dx = x - src.x, dy = y - src.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    const k = src.kill * Math.exp(-d / src.radius);
    if (k > max) max = k;
  }
  return clamp3(max, 0, 1);
}
F[329] = function (meta) { return zrCalc; };

// --- weapon effects summary (fn456 It, fn455 inner) ---
F[456] = function (meta) {
  const wc = meta.closure[0].v;
  const Sc = meta.closure[1].v;
  return function (arg0, arg1, arg2, arg3, arg4) {
    let bestHemp;
    const results = arg0.map(function (item) {
      const r = wc(item, arg1, arg2, arg3, arg4);
      if (r.hemp !== undefined && (bestHemp === undefined || r.hemp.e1Vm > bestHemp.e1Vm)) bestHemp = r.hemp;
      const out = {};
      for (const k in r) out[k] = r[k];
      out.thermalArrivalS = item.burst.timeS + r.thermalArrivalS;
      out.thermalEndS = item.burst.timeS + r.thermalEndS;
      return out;
    });
    const summary = Sc(results);
    const ret = {};
    for (const k in summary) ret[k] = summary[k];
    ret.firstThermalS = summary.thermalEndS;
    if (bestHemp !== undefined) ret.hemp = bestHemp;
    return ret;
  };
};

// --- top-level simulation orchestrator fn454 oa ---
F[454] = function (meta) {
  return function oaHand(arg0, arg1) {
    let opts = arg1;
    if (opts === undefined) opts = {};
    const It = meta.closure[0].v, Sr = meta.closure[1].v, nn = meta.closure[2].v,
      no = meta.closure[3].v, Nn = meta.closure[4].v, pr = meta.closure[5].v,
      yt = meta.closure[6].v, Tc = meta.closure[7].v, qa = meta.closure[8].v,
      eo = meta.closure[9].v, fr = meta.closure[10].v, vc = meta.closure[11].v,
      bc = meta.closure[12].v, RNG = meta.closure[13].v, ot = meta.closure[14].v,
      Li = meta.closure[15].v, Ac = meta.closure[16].v, zr = meta.closure[17].v,
      to = meta.closure[18].v, $e = meta.closure[19].v;
    const scenario = qa(arg0);
    const seed = opts.seed != null ? opts.seed : scenario.seed;
    const warnings = [];
    const timeline = [];
    const pushEvent = function (ev) {
      timeline.push(ev);
      if (opts.onEvent != null) opts.onEvent(ev);
    };
    const eoRes = eo(scenario.polygon.buildings, scenario.polygon.population);
    const cohorts = eoRes.cohorts;
    const outdoor = eoRes.outdoor;
    const populationTotal = fr(scenario.polygon.population);
    const timeOfDay = scenario.weather.time_of_day;
    const synergy = ((scenario.casualty_model != null ? scenario.casualty_model.synergy : undefined) !== false);
    const detonations = [];
    for (const weapon of scenario.weapons) {
      const det = vc(weapon, scenario, seed);
      if (det.failed) {
        warnings.push('weapon ' + weapon.id + ': ' + det.failureReason);
        pushEvent({ timeS: det.timeS, kind: 'failure', objectId: weapon.id });
        continue;
      }
      const combo = bc(det, scenario);
      detonations.push(combo);
      warnings.push(...combo.result.warnings);
      pushEvent({ timeS: det.launchTimeS, kind: 'launch', objectId: weapon.id });
      pushEvent({ timeS: det.timeS, kind: 'detonation', objectId: weapon.id });
    }
    detonations.sort(function (a, b) {
      const diff = a.burst.timeS - b.burst.timeS;
      if (diff) return diff;
      return a.burst.weaponId.localeCompare(b.burst.weaponId);
    });
    if (scenario.weapons.length && detonations.length === 0) warnings.push('no weapon detonated');
    if (scenario.audit != null && scenario.audit.snapshots) warnings.push('audit snapshots not implemented: timeline only');
    const buildingsMap = new Map(scenario.polygon.buildings.map(function (b) { return [b.id, b]; }));
    const cohortStates = cohorts.map(function (c) {
      const dres = It(detonations, scenario, c.x, c.y, c.id);
      const bld = buildingsMap.get(c.id);
      const state = Sr(nn(bld), dres.overpressurePa);
      const occ = no(c, timeOfDay);
      const mix = Nn(c.class, 1, c.shelter);
      return {
        cohort: c, building: bld, p: dres.overpressurePa, fluence: dres.fluenceJcm2,
        prompt: dres.promptDoseGy, promptSv: dres.promptDoseSv, fallout: dres.falloutDoseGy,
        thermalTimeS: dres.firstThermalS, state: state, occupants: occ, mix: mix
      };
    });
    const size = scenario.polygon.size_m;
    const width = size[0], height = size[1];
    let minBurst;
    if (detonations.length > 0) {
      minBurst = Math.min(...detonations.map(function (d) { return d.burst.timeS; }));
    } else minBurst = 0;
    const buildingStates = cohortStates.map(function (cs) {
      const c = cs.cohort, b = cs.building;
      let fp = b.footprint_m2;
      if (fp == null) {
        fp = b.shape === 'circle' ? Math.PI * Math.pow(b.width_m / 2, 2) : Math.pow(b.width_m, 2);
      }
      return {
        id: c.id, x: c.x, y: c.y,
        radiusM: Math.sqrt(fp / Math.PI),
        heightM: b.height_m,
        material: nn(b),
        floorAreaM2: pr(b),
        footprintAreaM2: fp,
        damageState: cs.state,
        fluenceJcm2: cs.fluence,
        overpressurePa: cs.p,
        ignitionTimeS: Number.isFinite(cs.thermalTimeS) ? cs.thermalTimeS : minBurst
      };
    });
    const fireRng = new RNG(((seed ^ ot('fire')) >>> 0));
    const fireOpts = {
      windSpeedMs: scenario.weather.wind_speed_ms,
      windToDeg: scenario.weather.wind_to_deg,
      precipitation: scenario.weather.precipitation != null ? scenario.weather.precipitation : 'none',
      precipitationMmH: scenario.weather.precipitation_mm_h != null ? scenario.weather.precipitation_mm_h : 0,
      timeOfDay: timeOfDay
    };
    const fireRes = Li(buildingStates, fireOpts, fireRng, {
      polygonAreaM2: width * height,
      endTimeS: scenario.end_time_s
    });
    warnings.push(...fireRes.warnings);
    for (const b of fireRes.buildings.values()) {
      if (b.ignited) pushEvent({ timeS: b.ignitionTimeS, kind: 'ignition', objectId: b.id });
    }
    if (fireRes.firestorm && fireRes.firestormStartS !== undefined) {
      pushEvent({ timeS: fireRes.firestormStartS, kind: 'firestorm' });
    }
    const cohortCasualties = cohortStates.map(function (cs) {
      const fb = fireRes.buildings.get(cs.cohort.id);
      const fireKill = fb == null ? 0 : (fb.fireKill != null ? fb.fireKill : 0);
      const eff = {
        overpressurePa: cs.p, fluenceJcm2: cs.fluence, promptDoseGy: cs.prompt,
        promptDoseSv: cs.promptSv, falloutDoseGy: cs.fallout, fire: fireKill
      };
      const res = yt(cs.occupants, cs.mix, eff, cs.state,
        scenario.medical_care != null ? scenario.medical_care : 'none', synergy);
      return {
        id: cs.cohort.id, overpressurePa: cs.p, damageState: cs.state,
        occupants: cs.occupants, killed: res.killed, injured: res.injured
      };
    });
    const ac = Ac(scenario);
    const x0 = ac.x0, y0 = ac.y0;
    const cellSize = 100;
    const nx = Math.max(1, Math.round(width / cellSize));
    const ny = Math.max(1, Math.round(height / cellSize));
    const totalOcc = cohortCasualties.reduce(function (a, b) { return a + b.occupants; }, 0) + outdoor;
    let scale;
    if (totalOcc > populationTotal && totalOcc > 0) scale = populationTotal / totalOcc;
    else scale = 1;
    if (scale < 1) {
      for (const c of cohortCasualties) {
        c.occupants *= scale;
        c.killed *= scale;
        c.injured *= scale;
      }
    }
    const outdoorPerCell = outdoor * scale / (nx * ny);
    let killed = 0, injured = 0;
    const byCause = { blast: 0, thermal: 0, prompt: 0, fallout: 0, fire: 0 };
    for (const c of cohortCasualties) { killed += c.killed; injured += c.injured; }
    const resMix = Nn('residential', 1 - to(timeOfDay));
    const medCare = scenario.medical_care != null ? scenario.medical_care : 'none';
    for (let ix = 0; ix < nx; ix++) {
      for (let iy = 0; iy < ny; iy++) {
        const x = x0 + (ix + 0.5) * (width / nx);
        const y = y0 + (iy + 0.5) * (height / ny);
        const eff = It(detonations, scenario, x, y);
        eff.fire = zr(x, y, buildingStates, fireRes);
        const cr = yt(outdoorPerCell, resMix, eff, 'intact', medCare, synergy);
        killed += cr.killed;
        injured += cr.injured;
        byCause.blast += cr.byCause.blast * outdoorPerCell;
        byCause.thermal += cr.byCause.thermal * outdoorPerCell;
        byCause.prompt += cr.byCause.prompt * outdoorPerCell;
        byCause.fallout += cr.byCause.fallout * outdoorPerCell;
        byCause.fire += cr.byCause.fire * outdoorPerCell;
      }
    }
    const cohortMap = new Map(cohortCasualties.map(function (c) { return [c.id, c]; }));
    for (const cs of cohortStates) {
      const cRes = cohortMap.get(cs.cohort.id);
      const fb = fireRes.buildings.get(cs.cohort.id);
      const fireKill = fb == null ? 0 : (fb.fireKill != null ? fb.fireKill : 0);
      const eff = {
        overpressurePa: cs.p, fluenceJcm2: cs.fluence, promptDoseGy: cs.prompt,
        promptDoseSv: cs.promptSv, falloutDoseGy: cs.fallout, fire: fireKill
      };
      const cr = yt(cRes.occupants, cs.mix, eff, cRes.damageState, medCare, synergy);
      byCause.blast += cr.byCause.blast * cRes.occupants;
      byCause.thermal += cr.byCause.thermal * cRes.occupants;
      byCause.prompt += cr.byCause.prompt * cRes.occupants;
      byCause.fallout += cr.byCause.fallout * cRes.occupants;
      byCause.fire += cr.byCause.fire * cRes.occupants;
    }
    const targets = scenario.targets.map(function (t) {
      return Tc(t, detonations, scenario, buildingStates, fireRes, synergy);
    });
    let falloutShare;
    if (killed > 0) {
      falloutShare = Math.min(byCause.fallout / Math.max(
        byCause.blast + byCause.thermal + byCause.prompt + byCause.fallout + byCause.fire, 1e-9), 1);
    } else falloutShare = 0;
    const casualties = {
      population: populationTotal,
      killedImmediate: killed * (1 - falloutShare),
      killed30d: killed * falloutShare,
      injured: Math.max(0, Math.min(injured, populationTotal - killed)),
      unaffected: Math.max(populationTotal - killed - injured, 0),
      byCause: byCause
    };
    const detResults = detonations.map(function (d) { return d.result; });
    timeline.sort(function (a, b) {
      const dt = a.timeS - b.timeS;
      if (dt) return dt;
      const k = a.kind.localeCompare(b.kind);
      if (k) return k;
      return (a.objectId != null ? a.objectId : '').localeCompare(b.objectId != null ? b.objectId : '');
    });
    const fire = {
      ignitions: fireRes.ignitions,
      firestorm: fireRes.firestorm,
      burnedAreaM2: fireRes.burnedAreaM2,
      fuelIndexMjM2: fireRes.fuelIndexMjM2
    };
    if (fireRes.firestormStartS !== undefined) fire.firestormStartS = fireRes.firestormStartS;
    const resultInts = [
      $e(detResults.slice(0, 10)),
      $e(cohortCasualties.slice(0, 10)),
      $e(targets.slice(0, 10)),
      $e(casualties),
      $e(fire),
      ot(String(timeline.length))
    ];
    return {
      scenario: scenario,
      seed: seed,
      status: 'complete',
      events: timeline.length,
      detonations: detResults,
      buildings: cohortCasualties,
      targets: targets,
      casualties: casualties,
      fire: fire,
      warnings: warnings,
      timeline: timeline,
      resultInts: resultInts
    };
  };
};

module.exports = F; module.exports._dbg = { integrateTrajectory, buildProjectile, rk4Step, gtHand, atmosphere };
