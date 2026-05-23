import React, { useState, useEffect, useRef, useMemo } from 'react';

const NUM_ANGLES = 256;
const NUM_HARMONICS = 40;
const SOFTNESS = 22;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const TURING_N = 96;
const TURING_HIST_MAX = 200;

// Audio frequency: logarithmic slider mapping
const FREQ_MIN = 20;
const FREQ_MAX = 220;
const FREQ_SLIDER_RES = 1000;
const sliderToFreq = (s) => FREQ_MIN * Math.pow(FREQ_MAX / FREQ_MIN, s / FREQ_SLIDER_RES);
const freqToSlider = (f) => FREQ_SLIDER_RES * Math.log(f / FREQ_MIN) / Math.log(FREQ_MAX / FREQ_MIN);

// Harmonic EQ bands — each controls a range of k indices.
// Borders chosen at structural breakpoints: 1-6 (gross asymmetry through hexagonal),
// 7-12 (12-fold and harmonics up to Flower-of-Life full), 13-20 (fine packing, Fibonacci 13/21),
// 21-30 (high-order phyllo), 31-39 (very fine detail).
const EQ_BANDS = [
  { name: 'k 1-6',   lo: 1,  hi: 6,  desc: 'gross asymmetry through hexagonal' },
  { name: 'k 7-12',  lo: 7,  hi: 12, desc: 'second-ring / 12-fold' },
  { name: 'k 13-20', lo: 13, hi: 20, desc: 'fine packing / Fibonacci 13' },
  { name: 'k 21-30', lo: 21, hi: 30, desc: 'high-order phyllo / 21,24' },
  { name: 'k 31-39', lo: 31, hi: 39, desc: 'finest spatial detail' },
];
const DEFAULT_BANDS = EQ_BANDS.map(() => 1.0);

const STORAGE_KEY = 'morpho_patches_v1';

const cmul = (a, b, s = 1) => ({
  re: s * (a.re * b.re - a.im * b.im),
  im: s * (a.re * b.im + a.im * b.re),
});
const csqrt = (z) => {
  const r = Math.hypot(z.re, z.im);
  const sgn = z.im < 0 ? -1 : 1;
  return {
    re: Math.sqrt(Math.max(0, (r + z.re) / 2)),
    im: sgn * Math.sqrt(Math.max(0, (r - z.re) / 2)),
  };
};

// ── Geometric generators (unchanged from v4) ──────────────────────────────

function getFlowerPositions() {
  const p = [{ x: 0, y: 0 }];
  for (let i = 0; i < 6; i++) {
    const a = i * Math.PI / 3;
    p.push({ x: Math.cos(a), y: Math.sin(a) });
  }
  const r2 = [];
  for (let i = 0; i < 6; i++) {
    const a = Math.PI / 6 + i * Math.PI / 3;
    r2.push({ x: Math.sqrt(3) * Math.cos(a), y: Math.sqrt(3) * Math.sin(a), a });
  }
  for (let i = 0; i < 6; i++) {
    const a = i * Math.PI / 3;
    r2.push({ x: 2 * Math.cos(a), y: 2 * Math.sin(a), a: a + 1e-4 });
  }
  r2.sort((p, q) => p.a - q.a);
  p.push(...r2.map(q => ({ x: q.x, y: q.y })));
  return p;
}

function getPhyllotaxisPositions(n) {
  const p = [];
  for (let i = 0; i < n; i++) {
    const a = i * GOLDEN_ANGLE;
    const r = 0.42 * Math.sqrt(i + 1);
    p.push({ x: r * Math.cos(a), y: r * Math.sin(a) });
  }
  return p;
}

function getNFold(n) {
  const p = [{ x: 0, y: 0 }];
  for (let i = 0; i < n; i++) {
    const a = i * 2 * Math.PI / n;
    p.push({ x: Math.cos(a), y: Math.sin(a) });
  }
  return p;
}

function getTreeStructure(maxNodes, branchAngle, lengthRatio, numTrunks, trunkLen) {
  const nodes = [{ x: 0, y: 0, parent: -1 }];
  const queue = [];
  for (let i = 0; i < numTrunks && nodes.length < maxNodes; i++) {
    const a = i * 2 * Math.PI / numTrunks;
    nodes.push({ x: trunkLen * Math.cos(a), y: trunkLen * Math.sin(a), parent: 0 });
    queue.push({ idx: nodes.length - 1, d: a, len: trunkLen });
  }
  while (nodes.length < maxNodes && queue.length > 0) {
    const par = queue.shift();
    const pn = nodes[par.idx];
    for (const sign of [-1, 1]) {
      if (nodes.length >= maxNodes) break;
      const newD = par.d + sign * branchAngle;
      const newLen = par.len * lengthRatio;
      nodes.push({ x: pn.x + newLen * Math.cos(newD), y: pn.y + newLen * Math.sin(newD), parent: par.idx });
      queue.push({ idx: nodes.length - 1, d: newD, len: newLen });
    }
  }
  return nodes;
}

function getPenroseVertices(maxN, maxR = 5) {
  const e = [];
  for (let i = 0; i < 5; i++) e.push([Math.cos(2 * Math.PI * i / 5), Math.sin(2 * Math.PI * i / 5)]);
  const gamma = [0.13, 0.27, -0.21, 0.07, -0.26];
  const verts = new Map();
  const gridSize = 7;
  for (let r = 0; r < 5; r++) {
    for (let s = r + 1; s < 5; s++) {
      const a = e[r][0], b = e[r][1], c = e[s][0], d = e[s][1];
      const det = a * d - b * c;
      if (Math.abs(det) < 1e-9) continue;
      for (let kr = -gridSize; kr <= gridSize; kr++) {
        for (let ks = -gridSize; ks <= gridSize; ks++) {
          const u = kr - gamma[r], v = ks - gamma[s];
          const x = (d * u - b * v) / det;
          const y = (-c * u + a * v) / det;
          if (Math.hypot(x, y) > maxR + 1) continue;
          const K = [0, 0, 0, 0, 0];
          for (let t = 0; t < 5; t++) K[t] = Math.ceil(e[t][0] * x + e[t][1] * y + gamma[t]);
          K[r] = kr; K[s] = ks;
          let vx = 0, vy = 0;
          for (let t = 0; t < 5; t++) { vx += K[t] * e[t][0]; vy += K[t] * e[t][1]; }
          const key = `${vx.toFixed(3)},${vy.toFixed(3)}`;
          if (!verts.has(key)) verts.set(key, { x: vx, y: vy });
        }
      }
    }
  }
  return Array.from(verts.values())
    .filter(v => Math.hypot(v.x, v.y) < maxR)
    .sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y))
    .slice(0, maxN);
}

function getApollonianCircles(maxN) {
  const R = 2;
  const r0 = Math.sqrt(3) * R / (2 + Math.sqrt(3));
  const d = R - r0;
  const all = [{ x: 0, y: 0, r: R, k: -1 / R, bounding: true }];
  const initialInner = [];
  for (let i = 0; i < 3; i++) {
    const a = -Math.PI / 2 + i * 2 * Math.PI / 3;
    all.push({ x: d * Math.cos(a), y: d * Math.sin(a), r: r0, k: 1 / r0 });
    initialInner.push(all.length - 1);
  }
  const k_center = (1 / r0) * (3 + 2 * Math.sqrt(3));
  all.push({ x: 0, y: 0, r: 1 / k_center, k: k_center });
  const centerIdx = all.length - 1;
  const queue = [];
  for (let i = 0; i < 3; i++) queue.push([0, initialInner[i], initialInner[(i + 1) % 3]]);
  for (let i = 0; i < 3; i++) queue.push([initialInner[i], initialInner[(i + 1) % 3], centerIdx]);

  const tryAdd = (i, j, k) => {
    const c1 = all[i], c2 = all[j], c3 = all[k];
    const sumk = c1.k + c2.k + c3.k;
    const inside = c1.k * c2.k + c2.k * c3.k + c1.k * c3.k;
    if (inside < -1e-9) return null;
    const sq = Math.sqrt(Math.max(0, inside));
    for (const k4 of [sumk + 2 * sq, sumk - 2 * sq]) {
      if (k4 <= 1e-6) continue;
      const r4 = 1 / k4;
      if (r4 < 0.003) continue;
      const z1 = { re: c1.x, im: c1.y }, z2 = { re: c2.x, im: c2.y }, z3 = { re: c3.x, im: c3.y };
      const sum_zk = {
        re: z1.re * c1.k + z2.re * c2.k + z3.re * c3.k,
        im: z1.im * c1.k + z2.im * c2.k + z3.im * c3.k,
      };
      const p12 = cmul(z1, z2, c1.k * c2.k);
      const p23 = cmul(z2, z3, c2.k * c3.k);
      const p13 = cmul(z1, z3, c1.k * c3.k);
      const inside_z = { re: p12.re + p23.re + p13.re, im: p12.im + p23.im + p13.im };
      const sqz = csqrt(inside_z);
      for (const sign of [1, -1]) {
        const x = (sum_zk.re + 2 * sign * sqz.re) / k4;
        const y = (sum_zk.im + 2 * sign * sqz.im) / k4;
        const dup = all.some(c => Math.hypot(c.x - x, c.y - y) < 0.005 && Math.abs(c.r - r4) < 0.005);
        if (dup) continue;
        if (Math.hypot(x, y) + r4 > R + 0.005) continue;
        return { x, y, r: r4, k: k4 };
      }
    }
    return null;
  };

  while (all.filter(c => !c.bounding).length < maxN && queue.length > 0) {
    const [i, j, k] = queue.shift();
    const result = tryAdd(i, j, k);
    if (result) {
      all.push(result);
      const ni = all.length - 1;
      queue.push([i, j, ni], [j, k, ni], [i, k, ni]);
    }
  }
  return all.filter(c => !c.bounding);
}

// ── Turing reaction-diffusion (Gray-Scott) ────────────────────────────────

const TURING_PRESETS = {
  spots:   { name: 'SPOTS',   F: 0.0400, k: 0.0600 },
  mitosis: { name: 'MITOSIS', F: 0.0367, k: 0.0649 },
  worms:   { name: 'WORMS',   F: 0.0620, k: 0.0610 },
  coral:   { name: 'CORAL',   F: 0.0545, k: 0.0620 },
  stripes: { name: 'STRIPES', F: 0.0220, k: 0.0510 },
};

function initTuringState(F, k) {
  const N = TURING_N;
  const size = N * N;
  const state = {
    N, F, k, Du: 0.16, Dv: 0.08, dt: 1.0,
    uA: new Float32Array(size).fill(1.0),
    vA: new Float32Array(size),
    uB: new Float32Array(size),
    vB: new Float32Array(size),
    current: 0,
    history: [],
    step: 0,
    maxRho: 0.001,
    maxMag: 0.001,
    sampleRFrac: 0.32,
  };
  // Seed: cluster in center with noise
  const cx = N / 2, cy = N / 2;
  const seedR = N * 0.08;
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < N; j++) {
      const dx = i - cx, dy = j - cy;
      if (dx * dx + dy * dy < seedR * seedR) {
        const idx = i * N + j;
        state.uA[idx] = 0.5 + (Math.random() - 0.5) * 0.05;
        state.vA[idx] = 0.25 + (Math.random() - 0.5) * 0.05;
      }
    }
  }
  // Initial sample
  const rho = sampleTuringRing(state);
  const spec = dft(rho);
  state.history.push({ rho, spec });
  return state;
}

function stepTuring(state) {
  const { N, F, k, Du, Dv, dt, current } = state;
  const u = current === 0 ? state.uA : state.uB;
  const v = current === 0 ? state.vA : state.vB;
  const nu = current === 0 ? state.uB : state.uA;
  const nv = current === 0 ? state.vB : state.vA;
  for (let i = 0; i < N; i++) {
    const ip = (i + 1) % N, im = (i - 1 + N) % N;
    for (let j = 0; j < N; j++) {
      const jp = (j + 1) % N, jm = (j - 1 + N) % N;
      const idx = i * N + j;
      const lapU = u[ip * N + j] + u[im * N + j] + u[i * N + jp] + u[i * N + jm] - 4 * u[idx];
      const lapV = v[ip * N + j] + v[im * N + j] + v[i * N + jp] + v[i * N + jm] - 4 * v[idx];
      const uvv = u[idx] * v[idx] * v[idx];
      nu[idx] = u[idx] + dt * (Du * lapU - uvv + F * (1 - u[idx]));
      nv[idx] = v[idx] + dt * (Dv * lapV + uvv - (F + k) * v[idx]);
    }
  }
  state.current = 1 - state.current;
}

function sampleTuringRing(state) {
  const { N, current, sampleRFrac } = state;
  const v = current === 0 ? state.vA : state.vB;
  const cx = N / 2, cy = N / 2;
  const sR = N * sampleRFrac;
  const rho = new Float64Array(NUM_ANGLES);
  for (let i = 0; i < NUM_ANGLES; i++) {
    const th = (i / NUM_ANGLES) * 2 * Math.PI;
    const px = cx + sR * Math.cos(th);
    const py = cy + sR * Math.sin(th);
    const x0 = Math.floor(px), y0 = Math.floor(py);
    const fx = px - x0, fy = py - y0;
    const x0w = ((x0 % N) + N) % N;
    const x1w = ((x0 + 1) % N + N) % N;
    const y0w = ((y0 % N) + N) % N;
    const y1w = ((y0 + 1) % N + N) % N;
    rho[i] =
      (1 - fx) * (1 - fy) * v[x0w * N + y0w] +
      fx * (1 - fy) * v[x1w * N + y0w] +
      (1 - fx) * fy * v[x0w * N + y1w] +
      fx * fy * v[x1w * N + y1w];
  }
  return rho;
}

// ── Generator registry ────────────────────────────────────────────────────
const GENERATORS = {
  flower:    { name: 'FLOWER',  kind: 'organic',   positions: getFlowerPositions(),         sampleR: 1.5, circleR: 1.0, stages: 19, desc: 'Hexagonal close-packing. Harmonics at k=6, 12, 18.' },
  phyllo:    { name: 'PHYLLO',  kind: 'organic',   positions: getPhyllotaxisPositions(80),  sampleR: 3.6, circleR: 0.48, stages: 80, desc: 'Golden-angle spiral. Fibonacci harmonics: 5→8→13→21→34.' },
  tree:      { name: 'TREE',    kind: 'organic',   positions: getTreeStructure(50, 0.38, 0.72, 6, 0.95), sampleR: 1.75, circleR: 0.22, stages: 50, hasParents: true, desc: 'Branching morphogenesis. Lungs, vasculature, dendrites.' },
  apollonian:{ name: 'APOLLO',  kind: 'organic',   positions: getApollonianCircles(60),     sampleR: 1.5, circleR: null, stages: 60, desc: 'Apollonian gasket. Variable cell sizes via Descartes\' theorem.' },
  penrose:   { name: 'PENROSE', kind: 'quasi',     positions: getPenroseVertices(90, 4.5),  sampleR: 2.8, circleR: 0.28, stages: 90, desc: 'Pentagrid Penrose tiling. 5-fold local, never periodic.' },
  turing:    { name: 'TURING',  kind: 'emergent',  positions: [],                            sampleR: 0,    circleR: null, stages: 0,  desc: 'Gray-Scott reaction-diffusion. Mode competition. The actual physics behind morphogenesis.' },
  cryst5:    { name: '5-FOLD',  kind: 'inorganic', positions: getNFold(5),                   sampleR: 1.5, circleR: 1.0, stages: 1,  desc: 'Static 5-fold crystal. Drone at k=5.' },
  cryst8:    { name: '8-FOLD',  kind: 'inorganic', positions: getNFold(8),                   sampleR: 1.5, circleR: 1.0, stages: 1,  desc: 'Static 8-fold crystal. Drone at k=8.' },
};

const KIND_COLOR = {
  organic:   '#34d399',
  quasi:     '#fbbf24',
  emergent:  '#a78bfa',
  inorganic: '#f472b6',
};

const member = (d, r) => 1 / (1 + Math.exp(SOFTNESS * (d - r)));

function computeRho(positions, sampleR, defaultR) {
  const rho = new Float64Array(NUM_ANGLES);
  for (let i = 0; i < NUM_ANGLES; i++) {
    const th = (i / NUM_ANGLES) * 2 * Math.PI;
    const px = sampleR * Math.cos(th), py = sampleR * Math.sin(th);
    let s = 0;
    for (let j = 0; j < positions.length; j++) {
      const dx = px - positions[j].x, dy = py - positions[j].y;
      const r = positions[j].r != null ? positions[j].r : defaultR;
      s += member(Math.sqrt(dx * dx + dy * dy), r);
    }
    rho[i] = s;
  }
  return rho;
}

function dft(signal) {
  const N = signal.length;
  const out = [];
  for (let k = 0; k < NUM_HARMONICS; k++) {
    let re = 0, im = 0;
    for (let n = 0; n < N; n++) {
      const a = -2 * Math.PI * k * n / N;
      re += signal[n] * Math.cos(a);
      im += signal[n] * Math.sin(a);
    }
    out.push({ re: re / N, im: im / N, mag: Math.sqrt(re * re + im * im) / N });
  }
  return out;
}

function idft(spectrum, N) {
  const sig = new Float64Array(N);
  for (let n = 0; n < N; n++) {
    let v = spectrum[0].re;
    for (let k = 1; k < spectrum.length; k++) {
      const a = 2 * Math.PI * k * n / N;
      v += 2 * (spectrum[k].re * Math.cos(a) - spectrum[k].im * Math.sin(a));
    }
    sig[n] = v;
  }
  return sig;
}

function interpSpec(all_spec, stage) {
  if (all_spec.length === 0) return new Array(NUM_HARMONICS).fill(0).map(() => ({ re: 0, im: 0, mag: 0 }));
  const last = all_spec.length - 1;
  const f = Math.min(Math.floor(stage), last);
  const c = Math.min(f + 1, last);
  if (f === c) return all_spec[f];
  const t = stage - f;
  return all_spec[f].map((coef, k) => {
    const b = all_spec[c][k];
    const re = coef.re * (1 - t) + b.re * t;
    const im = coef.im * (1 - t) + b.im * t;
    return { re, im, mag: Math.sqrt(re * re + im * im) };
  });
}

function applyFilter(spec, preset) {
  return spec.map((c, k) => {
    const g = preset.gain(k), dphi = preset.phase(k);
    const mag = Math.sqrt(c.re * c.re + c.im * c.im);
    const ph = Math.atan2(c.im, c.re);
    const nm = mag * g, np = ph + dphi;
    return { re: nm * Math.cos(np), im: nm * Math.sin(np), mag: nm };
  });
}

const PRESETS = {
  pure:   { name: 'PURE',   color: '#94a3b8', accent: '#cbd5e1', gain: () => 1, phase: () => 0, desc: 'Flat EQ. Bare eigenmodes.' },
  determ: { name: 'DETERM', color: '#22d3ee', accent: '#67e8f9', gain: (k) => { if (k === 0) return 1; const peaks = [5, 6, 8, 10, 12, 13, 16, 18, 21, 24, 34]; return peaks.includes(k) ? 2.6 : 0.1; }, phase: () => 0, desc: 'High-Q peaks at structural modes.' },
  reg:    { name: 'REGUL',  color: '#fb923c', accent: '#fdba74', gain: (k) => Math.exp(-k * 0.05) * 1.6 * (1 + 0.45 * (Math.sin(k * 7.3) + 0.6 * Math.sin(k * 3.1))), phase: (k) => 0.35 * Math.sin(k * 2.1), desc: 'Broad noisy envelope. Regulative.' },
  spiral: { name: 'SPIRAL', color: '#c084fc', accent: '#d8b4fe', gain: (k) => { if (k === 0) return 1; const peaks = [5, 6, 8, 10, 12, 13, 21]; return peaks.includes(k) ? 2.1 : Math.exp(-k * 0.08); }, phase: (k) => k * 0.28, desc: 'Phase rotation across harmonics. Chirality.' },
};

// Precompute static generators
const COMPUTED = {};
for (const [key, gen] of Object.entries(GENERATORS)) {
  if (gen.kind === 'emergent') { COMPUTED[key] = null; continue; }
  const all_rho = [], all_spec = [];
  if (gen.kind === 'inorganic') {
    const rho = computeRho(gen.positions, gen.sampleR, gen.circleR);
    all_rho.push(rho); all_spec.push(dft(rho));
  } else {
    for (let s = 0; s < gen.stages; s++) {
      const rho = computeRho(gen.positions.slice(0, s + 1), gen.sampleR, gen.circleR);
      all_rho.push(rho); all_spec.push(dft(rho));
    }
  }
  let max = 0, maxMag = 0;
  for (const r of all_rho) for (const v of r) if (v > max) max = v;
  for (const sp of all_spec) for (let k = 1; k < NUM_HARMONICS; k++) if (sp[k].mag > maxMag) maxMag = sp[k].mag;
  COMPUTED[key] = { all_rho, all_spec, max, maxMag };
}

const STAGE_LABEL = (genKey, s, ts) => {
  const i = Math.floor(s);
  const gen = GENERATORS[genKey];
  if (gen.kind === 'inorganic') return 'static · ∞';
  if (gen.kind === 'emergent') {
    if (!ts || ts.step === 0) return 'seeded';
    if (ts.step < 200) return 'nucleating';
    if (ts.step < 800) return 'mode competition';
    if (ts.step < 2500) return 'pattern selection';
    return 'stable wavelength';
  }
  if (genKey === 'flower') {
    if (i === 0) return 'monad'; if (i === 1) return 'vesica';
    if (i === 6) return 'seed of life'; if (i === 18) return 'flower of life';
  }
  if (genKey === 'phyllo') {
    if (i < 5) return 'primordia';
    if (i < 13) return '5-spirals';
    if (i < 21) return '8/13-spirals';
    if (i < 34) return '13/21-spirals';
    return '21/34-spirals';
  }
  if (genKey === 'tree') {
    if (i === 0) return 'seed'; if (i <= 6) return 'trunks';
    if (i <= 18) return 'primary'; if (i <= 42) return 'secondary';
    return 'tertiary';
  }
  if (genKey === 'apollonian') {
    if (i < 3) return 'first triad';
    if (i === 3) return 'central inscribed';
    if (i < 10) return 'first cusps';
    if (i < 25) return 'second cusps';
    return 'recursive fill';
  }
  if (genKey === 'penrose') {
    if (i === 0) return 'central vertex';
    if (i < 5) return '5-fold star';
    if (i < 15) return 'inner rhombs';
    if (i < 40) return 'second ring';
    return 'aperiodic expansion';
  }
  return `${i + 1} elements`;
};

export default function Morphogenesis() {
  const [genKey, setGenKey] = useState('turing');
  const [stage, setStage] = useState(0);
  const [presetKey, setPresetKey] = useState('pure');
  const [playing, setPlaying] = useState(false);
  const [showRaw, setShowRaw] = useState(true);
  const [audioOn, setAudioOn] = useState(false);
  const [freq, setFreq] = useState(55);
  const [playSpeed, setPlaySpeed] = useState(1.0);
  const [bandGains, setBandGains] = useState(DEFAULT_BANDS);
  const [structFloor, setStructFloor] = useState(0); // suppress k <= structFloor
  const [patches, setPatches] = useState([]);
  const [patchesOpen, setPatchesOpen] = useState(false);
  const [notes, setNotes] = useState('');
  const [loop, setLoop] = useState(false);
  const [loopStart, setLoopStart] = useState(0);
  const [loopEnd, setLoopEnd] = useState(0); // 0 = unset → full range
  const [loopShape, setLoopShape] = useState('fwd'); // 'fwd' | 'tri' | 'sin'
  const playPhase = useRef(0);

  const [turingPattern, setTuringPattern] = useState('spots');
  const [turingF, setTuringF] = useState(TURING_PRESETS.spots.F);
  const [turingK, setTuringK] = useState(TURING_PRESETS.spots.k);
  const [turingVersion, setTuringVersion] = useState(0);
  const turingRef = useRef(null);
  const turingTemp = useRef(null);

  const audio = useRef(null);
  const geom = useRef(null);
  const wave = useRef(null);
  const sgram = useRef(null);
  const curve = useRef(null);
  const spec = useRef(null);

  const gen = GENERATORS[genKey];
  const kindColor = KIND_COLOR[gen.kind];

  // Build live data object — for Turing, read from ref
  const comp = useMemo(() => {
    if (genKey === 'turing') {
      const ts = turingRef.current;
      if (!ts || ts.history.length === 0) {
        return { all_rho: [new Float64Array(NUM_ANGLES)], all_spec: [Array(NUM_HARMONICS).fill(0).map(() => ({ re: 0, im: 0, mag: 0 }))], max: 1, maxMag: 0.5 };
      }
      return {
        all_rho: ts.history.map(h => h.rho),
        all_spec: ts.history.map(h => h.spec),
        max: ts.maxRho,
        maxMag: ts.maxMag,
      };
    }
    return COMPUTED[genKey];
  }, [genKey, turingVersion]);

  const maxStage = Math.max(0, comp.all_spec.length - 1);
  const safeStage = Math.min(stage, maxStage);

  useEffect(() => { setStage(s => Math.min(s, maxStage)); }, [genKey, maxStage]);

  // Reset loop region on generator change (ranges don't carry over)
  useEffect(() => { setLoopStart(0); setLoopEnd(0); }, [genKey]);

  // Initialize Turing when first selected
  useEffect(() => {
    if (genKey === 'turing' && !turingRef.current) {
      turingRef.current = initTuringState(turingF, turingK);
      setStage(0);
      setTuringVersion(v => v + 1);
    }
  }, [genKey]);

  // Apply F/k changes to existing simulation
  useEffect(() => {
    if (genKey === 'turing' && turingRef.current) {
      turingRef.current.F = turingF;
      turingRef.current.k = turingK;
    }
  }, [turingF, turingK, genKey]);

  // Pattern preset → update F, k sliders
  useEffect(() => {
    const p = TURING_PRESETS[turingPattern];
    if (p) { setTuringF(p.F); setTuringK(p.k); }
  }, [turingPattern]);

  // Phase-based playback. Phase goes 0→1 per cycle; the shape function maps
  // phase to position. This lets FWD/TRI/SIN share the same engine.
  useEffect(() => {
    if (!playing || gen.kind === 'inorganic') return;
    if (genKey === 'turing' && !loop) return;
    const upper = maxStage;
    if (upper < 1) return;

    const regionActive = loop && loopEnd > loopStart && loopEnd <= upper;
    const effStart = regionActive ? loopStart : 0;
    const effEnd = regionActive ? Math.min(loopEnd, upper) : upper;
    const span = effEnd - effStart;
    if (span <= 0) return;

    const totalSec = Math.max(2.5, 10 * (span / Math.max(upper, 1))) / Math.max(playSpeed, 0.05);

    const phaseToPos = (phi) => {
      if (loop && loopShape === 'tri') {
        return effStart + span * (1 - Math.abs(2 * phi - 1));
      } else if (loop && loopShape === 'sin') {
        return effStart + span * 0.5 * (1 - Math.cos(2 * Math.PI * phi));
      }
      return effStart + span * phi;
    };

    let last = performance.now(), raf;
    const tick = (now) => {
      const dt = (now - last) / 1000; last = now;
      playPhase.current += dt / totalSec;
      if (!loop && playPhase.current >= 1) {
        setStage(effEnd);
        setPlaying(false);
        return;
      }
      const phi = playPhase.current % 1;
      setStage(phaseToPos(phi));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, maxStage, genKey, loop, loopShape, loopStart, loopEnd, gen.kind, playSpeed]);

  // Turing simulation loop — only when LOOP is off (otherwise we play back history)
  useEffect(() => {
    if (genKey !== 'turing' || !playing || loop) return;
    const BASE_STEPS = 8;
    const SAMPLE_EVERY = 20;
    let raf;
    const tick = () => {
      const ts = turingRef.current;
      if (!ts) { raf = requestAnimationFrame(tick); return; }
      const stepsThisFrame = Math.max(1, Math.round(BASE_STEPS * playSpeed));
      for (let s = 0; s < stepsThisFrame; s++) {
        stepTuring(ts);
        ts.step++;
        if (ts.step % SAMPLE_EVERY === 0) {
          const rho = sampleTuringRing(ts);
          const spectrum = dft(rho);
          ts.history.push({ rho, spec: spectrum });
          if (ts.history.length > TURING_HIST_MAX) ts.history.shift();
          for (let i = 0; i < rho.length; i++) if (rho[i] > ts.maxRho) ts.maxRho = rho[i];
          for (let k = 1; k < NUM_HARMONICS; k++) if (spectrum[k].mag > ts.maxMag) ts.maxMag = spectrum[k].mag;
        }
      }
      setStage(ts.history.length - 1);
      setTuringVersion(v => v + 1);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, genKey, loop, playSpeed]);

  const preset = PRESETS[presetKey];
  const interpedSpec = useMemo(() => interpSpec(comp.all_spec, safeStage), [comp, safeStage]);
  const rawRho = useMemo(() => idft(interpedSpec, NUM_ANGLES), [interpedSpec]);
  const biolSpec = useMemo(() => applyFilter(interpedSpec, preset), [interpedSpec, preset]);
  // Apply user EQ bands and structural floor as a second-stage spectral filter
  const filtSpec = useMemo(() => {
    return biolSpec.map((c, k) => {
      if (k <= structFloor && k > 0) return { re: 0, im: 0, mag: 0 };
      let gain = 1.0;
      for (let b = 0; b < EQ_BANDS.length; b++) {
        if (k >= EQ_BANDS[b].lo && k <= EQ_BANDS[b].hi) { gain = bandGains[b]; break; }
      }
      return { re: c.re * gain, im: c.im * gain, mag: c.mag * gain };
    });
  }, [biolSpec, bandGains, structFloor]);
  const filtRho = useMemo(() => idft(filtSpec, NUM_ANGLES), [filtSpec]);

  // Audio
  useEffect(() => {
    if (!audioOn) {
      if (audio.current) audio.current.gain.gain.setTargetAtTime(0, audio.current.ctx.currentTime, 0.05);
      return;
    }
    if (!audio.current) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      g.gain.value = 0;
      osc.connect(g); g.connect(ctx.destination);
      osc.start();
      audio.current = { ctx, osc, gain: g };
    }
    const a = audio.current;
    a.osc.frequency.setTargetAtTime(freq, a.ctx.currentTime, 0.03);
    const real = new Float32Array(NUM_HARMONICS);
    const imag = new Float32Array(NUM_HARMONICS);
    for (let k = 0; k < NUM_HARMONICS; k++) { real[k] = filtSpec[k].re; imag[k] = filtSpec[k].im; }
    real[0] = 0;
    try {
      const pw = a.ctx.createPeriodicWave(real, imag, { disableNormalization: false });
      a.osc.setPeriodicWave(pw);
    } catch (e) {}
    a.gain.gain.setTargetAtTime(0.08, a.ctx.currentTime, 0.04);
  }, [audioOn, filtSpec, freq]);

  useEffect(() => () => {
    if (audio.current) { try { audio.current.osc.stop(); audio.current.ctx.close(); } catch (e) {} }
  }, []);

  // ── Patches: load on mount ──────────────────────────────────────────────
  useEffect(() => {
    (async () => {
      try {
        const res = await window.storage.get(STORAGE_KEY);
        if (res && res.value) {
          const list = JSON.parse(res.value);
          if (Array.isArray(list)) setPatches(list);
        }
      } catch (e) {}
    })();
  }, []);

  const persistPatches = async (list) => {
    try { await window.storage.set(STORAGE_KEY, JSON.stringify(list)); } catch (e) {}
  };

  const savePatch = async () => {
    const patch = {
      id: Date.now().toString(36),
      ts: new Date().toISOString(),
      notes: notes.slice(0, 200),
      genKey,
      stage: safeStage,
      presetKey,
      freq,
      playSpeed,
      bandGains: [...bandGains],
      structFloor,
      loop,
      loopShape,
      loopStart,
      loopEnd,
      turingF: genKey === 'turing' ? turingF : null,
      turingK: genKey === 'turing' ? turingK : null,
      turingStep: genKey === 'turing' && turingRef.current ? turingRef.current.step : null,
    };
    const next = [patch, ...patches].slice(0, 60);
    setPatches(next);
    setNotes('');
    await persistPatches(next);
  };

  const loadPatch = (p) => {
    setGenKey(p.genKey);
    setPresetKey(p.presetKey || 'pure');
    setFreq(p.freq ?? 55);
    setPlaySpeed(p.playSpeed ?? 1.0);
    setBandGains(p.bandGains?.length === EQ_BANDS.length ? p.bandGains : DEFAULT_BANDS);
    setStructFloor(p.structFloor ?? 0);
    setLoop(!!p.loop);
    setLoopShape(p.loopShape || 'fwd');
    setLoopStart(p.loopStart ?? 0);
    setLoopEnd(p.loopEnd ?? 0);
    if (p.genKey === 'turing') {
      setTuringF(p.turingF ?? TURING_PRESETS.spots.F);
      setTuringK(p.turingK ?? TURING_PRESETS.spots.k);
    }
    setStage(p.stage ?? 0);
    setPlaying(false);
  };

  const deletePatch = async (id) => {
    const next = patches.filter(p => p.id !== id);
    setPatches(next);
    await persistPatches(next);
  };

  const resetBands = () => setBandGains(DEFAULT_BANDS);

  // Geometry canvas — branches between standard and Turing rendering
  useEffect(() => {
    const c = geom.current; if (!c) return;
    const ctx = c.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    const W = c.clientWidth, H = c.clientHeight;
    c.width = W * dpr; c.height = H * dpr;
    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#0a0d18';
    ctx.fillRect(0, 0, W, H);

    if (genKey === 'turing') {
      const ts = turingRef.current;
      if (!ts) return;
      const N = ts.N;
      const cellSize = Math.min(W, H) * 0.9 / N;
      const ox = (W - N * cellSize) / 2;
      const oy = (H - N * cellSize) / 2;

      // Render v concentration via temp canvas
      if (!turingTemp.current) {
        turingTemp.current = document.createElement('canvas');
        turingTemp.current.width = N;
        turingTemp.current.height = N;
      }
      const tmp = turingTemp.current;
      const tctx = tmp.getContext('2d');
      const img = tctx.createImageData(N, N);
      const v = ts.current === 0 ? ts.vA : ts.vB;
      for (let i = 0; i < N; i++) {
        for (let j = 0; j < N; j++) {
          const idx = i * N + j;
          const t = Math.min(1, v[idx] * 2.8);
          const pi = (j * N + i) * 4;
          // Dark indigo → bright violet/magenta colormap
          img.data[pi    ] = Math.floor(15 + 230 * Math.pow(t, 0.65));
          img.data[pi + 1] = Math.floor(8 + 110 * Math.pow(t, 1.6));
          img.data[pi + 2] = Math.floor(45 + 215 * Math.pow(t, 0.45));
          img.data[pi + 3] = 255;
        }
      }
      tctx.putImageData(img, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(tmp, ox, oy, N * cellSize, N * cellSize);

      // Sample ring overlay
      const cx = ox + N * cellSize / 2;
      const cy = oy + N * cellSize / 2;
      const ringR = N * ts.sampleRFrac * cellSize;
      ctx.beginPath();
      ctx.arc(cx, cy, ringR, 0, 2 * Math.PI);
      ctx.strokeStyle = preset.color + 'a0';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 4]);
      ctx.stroke();
      ctx.setLineDash([]);

      // Filtered boundary
      const maxF = Math.max(...filtRho.map(Math.abs), 0.001);
      ctx.beginPath();
      for (let i = 0; i <= NUM_ANGLES; i++) {
        const idx = i % NUM_ANGLES;
        const th = (idx / NUM_ANGLES) * 2 * Math.PI;
        const r = ringR + (filtRho[idx] / maxF) * (ringR * 0.35);
        const x = cx + r * Math.cos(th);
        const y = cy + r * Math.sin(th);
        i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
      }
      ctx.strokeStyle = preset.color;
      ctx.lineWidth = 2;
      ctx.shadowColor = preset.color; ctx.shadowBlur = 6;
      ctx.stroke();
      ctx.shadowBlur = 0;

      // Step counter
      ctx.fillStyle = 'rgba(248,250,252,0.65)';
      ctx.font = '10px ui-monospace, monospace';
      ctx.fillText(`step ${ts.step}`, 8, 14);
      ctx.fillText(`F=${ts.F.toFixed(4)}  k=${ts.k.toFixed(4)}`, 8, 26);
      return;
    }

    // Standard geometric rendering
    const maxCircleR = gen.circleR != null ? gen.circleR : 0.5;
    const span = gen.sampleR * 2 + maxCircleR * 2 + 1;
    const scale = Math.min(W, H) / span;
    const cx = W / 2, cy = H / 2;
    const isInorg = gen.kind === 'inorganic';
    const visEnd = isInorg ? gen.positions.length : Math.min(Math.ceil(safeStage) + 1, gen.positions.length);

    if (gen.hasParents) {
      for (let i = 1; i < visEnd; i++) {
        const node = gen.positions[i];
        if (node.parent < 0) continue;
        const par = gen.positions[node.parent];
        const opacity = isInorg ? 1 : Math.max(0, Math.min(1, safeStage - i + 1));
        if (opacity <= 0) continue;
        ctx.beginPath();
        ctx.moveTo(cx + par.x * scale, cy + par.y * scale);
        ctx.lineTo(cx + node.x * scale, cy + node.y * scale);
        ctx.strokeStyle = `rgba(148,163,184,${0.55 * opacity})`;
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
    }

    for (let i = 0; i < visEnd; i++) {
      const p = gen.positions[i];
      const opacity = isInorg ? 1 : Math.max(0, Math.min(1, safeStage - i + 1));
      if (opacity <= 0) continue;
      const r = p.r != null ? p.r : gen.circleR;
      const isLeading = !isInorg && i === Math.floor(safeStage) + (safeStage % 1 > 0 ? 1 : 0) && i > 0 && i < gen.positions.length;
      ctx.beginPath();
      ctx.arc(cx + p.x * scale, cy + p.y * scale, r * scale, 0, 2 * Math.PI);
      if (isLeading) {
        ctx.strokeStyle = preset.accent;
        ctx.lineWidth = 2;
        ctx.shadowColor = preset.color; ctx.shadowBlur = 6;
      } else {
        const a = i === 0 && genKey !== 'apollonian' ? 0.55 : 0.32;
        ctx.strokeStyle = `rgba(148,163,184,${a * opacity})`;
        ctx.lineWidth = 1;
      }
      ctx.stroke();
      ctx.shadowBlur = 0;
    }

    ctx.beginPath();
    ctx.arc(cx, cy, gen.sampleR * scale, 0, 2 * Math.PI);
    ctx.strokeStyle = preset.color + 'a0';
    ctx.lineWidth = 1; ctx.setLineDash([4, 4]); ctx.stroke();
    ctx.setLineDash([]);

    const maxF = Math.max(...filtRho.map(Math.abs), 0.1);
    ctx.beginPath();
    for (let i = 0; i <= NUM_ANGLES; i++) {
      const idx = i % NUM_ANGLES;
      const th = (idx / NUM_ANGLES) * 2 * Math.PI;
      const r = gen.sampleR + (filtRho[idx] / maxF) * 0.55;
      const x = cx + r * Math.cos(th) * scale;
      const y = cy + r * Math.sin(th) * scale;
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    ctx.strokeStyle = preset.color;
    ctx.lineWidth = 2;
    ctx.shadowColor = preset.color; ctx.shadowBlur = 6;
    ctx.stroke();
    ctx.shadowBlur = 0;
  }, [genKey, safeStage, presetKey, filtRho, turingVersion]);

  // Wavetable ρ(θ,t)
  useEffect(() => {
    const c = wave.current; if (!c) return;
    const ctx = c.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    const W = c.clientWidth, H = c.clientHeight;
    c.width = W * dpr; c.height = H * dpr;
    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#0a0d18';
    ctx.fillRect(0, 0, W, H);

    const cols = comp.all_rho.length;
    const colW = W / Math.max(cols, 1);
    const rowH = H / NUM_ANGLES;
    const gMax = comp.max;

    for (let s = 0; s < cols; s++) {
      const rho = comp.all_rho[s];
      for (let i = 0; i < NUM_ANGLES; i++) {
        const v = Math.min(1, Math.abs(rho[i]) / gMax);
        const r = Math.floor(255 * Math.pow(v, 0.55));
        const g = Math.floor(255 * Math.pow(Math.max(0, v - 0.2), 1.3));
        const b = Math.floor(70 * (1 - v) + 40 * v + 210 * Math.max(0, v - 0.7));
        ctx.fillStyle = `rgb(${r},${Math.min(255, g)},${Math.min(255, b)})`;
        ctx.fillRect(s * colW, i * rowH, colW + 0.6, rowH + 0.6);
      }
    }

    if (cols > 1) {
      // Loop region overlay
      if (loop && loopEnd > loopStart) {
        const x0 = loopStart * colW;
        const x1 = Math.min(loopEnd, cols - 1) * colW;
        ctx.fillStyle = preset.color + '22';
        ctx.fillRect(x0, 0, x1 - x0, H);
        ctx.strokeStyle = preset.color + 'd0';
        ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.moveTo(x0, 0); ctx.lineTo(x0, H); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(x1, 0); ctx.lineTo(x1, H); ctx.stroke();
      }
      const cx = (safeStage + 0.5) * colW;
      ctx.strokeStyle = '#f8fafc';
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(cx, 0); ctx.lineTo(cx, H); ctx.stroke();
      if (genKey !== 'turing') {
        ctx.fillStyle = 'rgba(248,250,252,0.55)';
        for (let s = 0; s <= maxStage; s++) ctx.fillRect(s * colW + colW / 2 - 0.5, H - 4, 1, 4);
      }
    } else {
      ctx.fillStyle = 'rgba(248,250,252,0.85)';
      ctx.font = '10px ui-monospace, monospace';
      ctx.fillText('STATIC · NO TIME', 8, 14);
    }
    ctx.fillStyle = 'rgba(248,250,252,0.55)';
    ctx.font = '9px ui-monospace, monospace';
    ctx.fillText('θ→', 4, H - 4);
    ctx.fillText(cols > 1 ? 't→' : '∞', W - 18, H - 4);
  }, [genKey, safeStage, maxStage, turingVersion, loop, loopStart, loopEnd, presetKey]);

  // Spectrogram |X(k,t)|
  useEffect(() => {
    const c = sgram.current; if (!c) return;
    const ctx = c.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    const W = c.clientWidth, H = c.clientHeight;
    c.width = W * dpr; c.height = H * dpr;
    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#0a0d18';
    ctx.fillRect(0, 0, W, H);

    const cols = comp.all_spec.length;
    const kMax = NUM_HARMONICS - 1;
    const colW = W / Math.max(cols, 1);
    const rowH = H / kMax;
    const mMax = comp.maxMag;

    for (let s = 0; s < cols; s++) {
      const sp = comp.all_spec[s];
      for (let k = 1; k <= kMax; k++) {
        const v = Math.min(1, sp[k].mag / mMax);
        const r = Math.floor(40 * (1 - v) + 250 * Math.pow(v, 0.7));
        const g = Math.floor(20 * (1 - v) + 120 * Math.pow(v, 1.5));
        const b = Math.floor(100 * (1 - v) + 240 * Math.pow(v, 0.4));
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.fillRect(s * colW, H - k * rowH, colW + 0.6, rowH + 0.6);
      }
    }

    const highlights = genKey === 'phyllo' ? [5, 8, 13, 21, 34]
                     : genKey === 'flower' ? [6, 12, 18]
                     : genKey === 'tree' ? [6, 12]
                     : genKey === 'apollonian' ? [3, 6, 9]
                     : genKey === 'penrose' ? [5, 10, 15, 20, 25]
                     : genKey === 'turing' ? [4, 8, 12, 16]
                     : genKey === 'cryst5' ? [5, 10, 15] : [8, 16, 24];
    for (const k of highlights) {
      const y = H - k * rowH;
      ctx.strokeStyle = 'rgba(248,250,252,0.18)';
      ctx.setLineDash([2, 3]);
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(248,250,252,0.7)';
      ctx.font = '8px ui-monospace, monospace';
      ctx.fillText(`k=${k}`, 3, y - 2);
    }

    if (cols > 1) {
      // Loop region overlay
      if (loop && loopEnd > loopStart) {
        const x0 = loopStart * colW;
        const x1 = Math.min(loopEnd, cols - 1) * colW;
        ctx.fillStyle = preset.color + '22';
        ctx.fillRect(x0, 0, x1 - x0, H);
        ctx.strokeStyle = preset.color + 'd0';
        ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.moveTo(x0, 0); ctx.lineTo(x0, H); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(x1, 0); ctx.lineTo(x1, H); ctx.stroke();
      }
      const cx = (safeStage + 0.5) * colW;
      ctx.strokeStyle = '#f8fafc';
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(cx, 0); ctx.lineTo(cx, H); ctx.stroke();
    }
    ctx.fillStyle = 'rgba(248,250,252,0.55)';
    ctx.font = '9px ui-monospace, monospace';
    ctx.fillText('k↑', W - 16, 12);
    ctx.fillText(cols > 1 ? 't→' : '∞', W - 16, H - 4);
  }, [genKey, safeStage, turingVersion, loop, loopStart, loopEnd, presetKey]);

  // Waveform
  useEffect(() => {
    const c = curve.current; if (!c) return;
    const ctx = c.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    const W = c.clientWidth, H = c.clientHeight;
    c.width = W * dpr; c.height = H * dpr;
    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#0a0d18';
    ctx.fillRect(0, 0, W, H);

    const m = Math.max(...rawRho.map(Math.abs), ...filtRho.map(Math.abs), 0.1);
    const pad = 12;
    ctx.strokeStyle = 'rgba(148,163,184,0.08)';
    for (let i = 0; i <= 6; i++) {
      const x = pad + (W - pad * 2) * i / 6;
      ctx.beginPath(); ctx.moveTo(x, pad); ctx.lineTo(x, H - pad); ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(148,163,184,0.25)';
    ctx.beginPath();
    ctx.moveTo(pad, H / 2); ctx.lineTo(W - pad, H / 2); ctx.stroke();

    if (showRaw) {
      ctx.beginPath();
      for (let i = 0; i < NUM_ANGLES; i++) {
        const x = pad + (i / NUM_ANGLES) * (W - pad * 2);
        const y = H / 2 - (rawRho[i] / m) * (H / 2 - pad);
        i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
      }
      ctx.strokeStyle = 'rgba(148,163,184,0.55)';
      ctx.lineWidth = 1.2; ctx.stroke();
    }

    ctx.beginPath();
    for (let i = 0; i < NUM_ANGLES; i++) {
      const x = pad + (i / NUM_ANGLES) * (W - pad * 2);
      const y = H / 2 - (filtRho[i] / m) * (H / 2 - pad);
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    ctx.strokeStyle = preset.color;
    ctx.lineWidth = 1.8;
    ctx.shadowColor = preset.color; ctx.shadowBlur = 4;
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.fillStyle = 'rgba(248,250,252,0.55)';
    ctx.font = '9px ui-monospace, monospace';
    ctx.fillText(`ρ(θ) @ t=${safeStage.toFixed(2)}`, 8, 14);
  }, [rawRho, filtRho, presetKey, safeStage, showRaw]);

  // Spectrum
  useEffect(() => {
    const c = spec.current; if (!c) return;
    const ctx = c.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    const W = c.clientWidth, H = c.clientHeight;
    c.width = W * dpr; c.height = H * dpr;
    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#0a0d18';
    ctx.fillRect(0, 0, W, H);

    const rawM = interpedSpec.map(c => c.mag);
    const filtM = filtSpec.map(c => c.mag);
    const maxM = Math.max(...rawM.slice(1), ...filtM.slice(1), 0.01);
    const pad = 14;
    const innerW = W - pad * 2;
    const bw = innerW / (NUM_HARMONICS - 1);

    ctx.strokeStyle = 'rgba(148,163,184,0.25)';
    ctx.beginPath();
    ctx.moveTo(pad, H - 14); ctx.lineTo(W - pad, H - 14); ctx.stroke();

    for (let k = 1; k < NUM_HARMONICS; k++) {
      const x = pad + (k - 1) * bw;
      const rh = (rawM[k] / maxM) * (H - 28);
      const fh = (filtM[k] / maxM) * (H - 28);
      if (showRaw) {
        ctx.fillStyle = 'rgba(148,163,184,0.45)';
        ctx.fillRect(x + 1, H - 14 - rh, bw * 0.4, rh);
      }
      ctx.fillStyle = preset.color;
      ctx.fillRect(x + 1 + bw * 0.45, H - 14 - fh, bw * 0.4, fh);
    }

    const highlights = genKey === 'phyllo' ? [5, 8, 13, 21, 34]
                     : genKey === 'flower' ? [6, 12, 18]
                     : genKey === 'tree' ? [6, 12]
                     : genKey === 'apollonian' ? [3, 6, 9]
                     : genKey === 'penrose' ? [5, 10, 15, 20, 25]
                     : genKey === 'turing' ? [4, 8, 12, 16]
                     : genKey === 'cryst5' ? [5, 10] : [8, 16, 24];
    ctx.font = '8px ui-monospace, monospace';
    for (let k = 1; k < NUM_HARMONICS; k++) {
      const x = pad + (k - 1) * bw;
      const hi = highlights.includes(k);
      ctx.fillStyle = hi ? preset.accent : 'rgba(248,250,252,0.32)';
      if (k % 2 === 0 || hi || k < 8) ctx.fillText(k, x, H - 3);
    }
    ctx.fillStyle = 'rgba(248,250,252,0.55)';
    ctx.fillText('|X(k)|', 6, 12);
  }, [interpedSpec, filtSpec, presetKey, showRaw, genKey]);

  const handleReset = () => {
    if (genKey === 'turing') {
      turingRef.current = initTuringState(turingF, turingK);
      setTuringVersion(v => v + 1);
    }
    setStage(0);
    setPlaying(false);
  };

  const handleRun = () => {
    if (gen.kind === 'inorganic') return;
    if (genKey !== 'turing' && stage >= maxStage) setStage(0);
    if (!playing) {
      // Initialize phase so playback continues from current playhead position
      const upper = maxStage;
      const regionActive = loop && loopEnd > loopStart && loopEnd <= upper;
      const effStart = regionActive ? loopStart : 0;
      const effEnd = regionActive ? Math.min(loopEnd, upper) : upper;
      const span = effEnd - effStart;
      if (span > 0) {
        const t = Math.max(0, Math.min(1, (safeStage - effStart) / span));
        if (loop && loopShape === 'tri') playPhase.current = 0.5 * t;
        else if (loop && loopShape === 'sin') playPhase.current = Math.acos(1 - 2 * t) / (2 * Math.PI);
        else playPhase.current = t;
      } else playPhase.current = 0;
    }
    setPlaying(p => !p);
  };

  const dominant = genKey === 'flower' ? 6 : genKey === 'phyllo' ? 13
                 : genKey === 'tree' ? 6 : genKey === 'apollonian' ? 6
                 : genKey === 'penrose' ? 10 : genKey === 'turing' ? 8
                 : genKey === 'cryst5' ? 5 : 8;
  const noteEst = (freq * dominant).toFixed(0);

  return (
    <div style={{
      background: 'radial-gradient(ellipse at top, #0f172a 0%, #050810 100%)',
      minHeight: '100vh', color: '#e2e8f0',
      fontFamily: 'ui-monospace, "SF Mono", "Cascadia Mono", Menlo, monospace',
      padding: '14px 12px 32px',
    }}>
      <div style={{ maxWidth: '900px', margin: '0 auto' }}>

        <div style={{ borderBottom: '1px solid #1e293b', paddingBottom: '10px', marginBottom: '12px' }}>
          <div style={{ fontSize: '9px', letterSpacing: '0.2em', color: '#64748b' }}>
            INSTRUMENT 05 · KRONECKSTAN AUDIO
          </div>
          <div style={{ fontSize: '20px', fontWeight: 700, letterSpacing: '-0.01em', color: '#f1f5f9' }}>
            morphogenesis<span style={{ color: preset.color }}>/</span>wavetable
            <span style={{ fontSize: '11px', color: '#64748b', marginLeft: '8px', fontWeight: 400 }}>
              v6 — sculpting & saving
            </span>
          </div>
          <div style={{ fontSize: '10px', color: '#94a3b8', marginTop: '2px' }}>
            geometric scaffolds · quasi-periodic order · live reaction-diffusion · static drones
          </div>
        </div>

        <div style={{ display: 'flex', gap: '10px', fontSize: '8px', color: '#64748b', marginBottom: '4px', letterSpacing: '0.1em', flexWrap: 'wrap' }}>
          {Object.entries(KIND_COLOR).map(([k, col]) => (
            <div key={k} style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
              <span style={{ width: '8px', height: '8px', background: col, borderRadius: '1px' }}></span>
              <span>{k.toUpperCase()}</span>
            </div>
          ))}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(70px, 1fr))', gap: '4px', marginBottom: '10px' }}>
          {Object.entries(GENERATORS).map(([k, g]) => {
            const sel = k === genKey;
            const accent = KIND_COLOR[g.kind];
            return (
              <button key={k} onClick={() => setGenKey(k)} style={{
                padding: '7px 2px', background: sel ? accent : 'transparent',
                color: sel ? '#0a0d18' : accent,
                border: `1px solid ${accent}`,
                borderRadius: '2px', fontSize: '9px', fontWeight: 700,
                letterSpacing: '0.04em', cursor: 'pointer', fontFamily: 'inherit',
                lineHeight: 1.2,
              }}>
                {g.name}
                <div style={{ fontSize: '7px', opacity: 0.7, marginTop: '2px' }}>{g.kind}</div>
              </button>
            );
          })}
        </div>

        <div style={{ display: 'flex', gap: '6px', alignItems: 'center', marginBottom: '8px', flexWrap: 'wrap' }}>
          <button onClick={handleRun} disabled={gen.kind === 'inorganic'}
            style={btn(playing ? preset.color : '#1e293b',
              playing ? '#0a0d18' : (gen.kind === 'inorganic' ? '#475569' : '#e2e8f0'), preset.color)}>
            {playing ? '◼ STOP' : (genKey === 'turing' && !loop ? '▶ SIM' : '▶ RUN')}
          </button>
          <button onClick={handleReset} style={btn('#1e293b', '#e2e8f0', '#334155')}>↺</button>
          {gen.kind !== 'inorganic' && (
            <button onClick={() => setLoop(l => !l)}
              style={btn(loop ? preset.color : '#0a0d18', loop ? '#0a0d18' : '#94a3b8', '#334155')}>
              ↻ LOOP {loop ? 'ON' : 'OFF'}
            </button>
          )}
          <button onClick={() => setShowRaw(s => !s)} style={btn(showRaw ? '#1e293b' : '#0a0d18', '#94a3b8', '#334155')}>
            RAW {showRaw ? 'ON' : 'OFF'}
          </button>
          <div style={{ marginLeft: 'auto', fontSize: '10px', color: '#94a3b8', textAlign: 'right' }}>
            <div style={{ color: preset.accent, fontWeight: 600 }}>
              t = {gen.kind === 'inorganic' ? '∞' : `${safeStage.toFixed(0)}/${maxStage}`}
            </div>
            <div style={{ fontSize: '9px', color: '#64748b' }}>{STAGE_LABEL(genKey, safeStage, turingRef.current)}</div>
          </div>
        </div>

        {gen.kind !== 'inorganic' && maxStage > 0 && (
          loop ? (
            <RegionTimeline
              max={maxStage}
              playhead={safeStage}
              start={loopStart}
              end={loopEnd > loopStart ? loopEnd : maxStage}
              color={preset.color}
              regionSet={loopEnd > loopStart}
              onChangePlayhead={(v) => { setStage(v); if (playing) setPlaying(false); }}
              onChangeStart={(v) => setLoopStart(Math.max(0, Math.min(v, (loopEnd > loopStart ? loopEnd : maxStage) - 1)))}
              onChangeEnd={(v) => setLoopEnd(Math.max(loopStart + 1, Math.min(v, maxStage)))}
            />
          ) : (
            <input type="range" min="0" max={maxStage} step={genKey === 'turing' ? 1 : 0.05} value={safeStage}
              onChange={(e) => setStage(parseFloat(e.target.value))}
              style={{ width: '100%', accentColor: preset.color, marginBottom: '10px', display: 'block' }} />
          )
        )}

        {loop && gen.kind !== 'inorganic' && maxStage > 0 && (
          <div style={{ display: 'flex', gap: '6px', marginBottom: '12px', alignItems: 'center', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '9px', color: '#64748b', letterSpacing: '0.1em' }}>SHAPE</span>
            {[
              { key: 'fwd', label: '→ FWD' },
              { key: 'tri', label: '↔ TRI' },
              { key: 'sin', label: '∿ SIN' },
            ].map(s => (
              <button key={s.key} onClick={() => setLoopShape(s.key)} style={{
                padding: '5px 8px',
                background: loopShape === s.key ? preset.color : 'transparent',
                color: loopShape === s.key ? '#0a0d18' : preset.color,
                border: `1px solid ${preset.color}80`,
                borderRadius: '2px', fontSize: '9px', fontWeight: 700,
                letterSpacing: '0.05em', cursor: 'pointer', fontFamily: 'inherit',
              }}>{s.label}</button>
            ))}
            <button onClick={() => { setLoopStart(0); setLoopEnd(0); }}
              style={btn('#1e293b', '#94a3b8', '#334155')}>CLR</button>
            <div style={{ marginLeft: 'auto', fontSize: '9px', color: '#64748b' }}>
              {loopEnd > loopStart
                ? `region ${Math.floor(loopStart)}–${Math.floor(loopEnd)} · span ${Math.floor(loopEnd - loopStart)}`
                : 'drag handles to set region'}
            </div>
          </div>
        )}

        <div style={{
          display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '10px',
          padding: '6px 8px', background: 'rgba(15,23,42,0.6)',
          border: `1px solid ${audioOn ? preset.color : '#1e293b'}`, borderRadius: '2px',
        }}>
          <button onClick={() => setAudioOn(a => !a)}
            style={btn(audioOn ? preset.color : '#1e293b', audioOn ? '#0a0d18' : '#e2e8f0', preset.color)}>
            {audioOn ? '♪ ON' : '♪ OFF'}
          </button>
          <div style={{ fontSize: '9px', color: '#64748b', minWidth: '46px' }}>
            {freq < 100 ? freq.toFixed(1) : Math.round(freq)}Hz
          </div>
          <input type="range" min="0" max={FREQ_SLIDER_RES} step="1"
            value={freqToSlider(freq)}
            onChange={(e) => setFreq(sliderToFreq(parseFloat(e.target.value)))}
            style={{ flex: 1, accentColor: preset.color }} />
          <div style={{ fontSize: '9px', color: preset.accent, fontWeight: 600, minWidth: '54px', textAlign: 'right' }}>
            peak ≈{noteEst}Hz
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '4px', marginBottom: '8px' }}>
          {Object.entries(PRESETS).map(([k, p]) => (
            <button key={k} onClick={() => setPresetKey(k)} style={{
              padding: '6px 4px',
              background: presetKey === k ? p.color : 'transparent',
              color: presetKey === k ? '#0a0d18' : p.color,
              border: `1px solid ${p.color}`,
              borderRadius: '2px', fontSize: '10px', fontWeight: 700,
              letterSpacing: '0.08em', cursor: 'pointer', fontFamily: 'inherit',
            }}>{p.name}</button>
          ))}
        </div>

        {/* Playback speed */}
        <div style={{
          display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '8px',
          padding: '6px 8px', background: 'rgba(15,23,42,0.4)',
          border: '1px solid #1e293b', borderRadius: '2px',
        }}>
          <span style={{ fontSize: '9px', color: '#64748b', letterSpacing: '0.1em', minWidth: '50px' }}>SPEED</span>
          <div style={{ fontSize: '9px', color: preset.accent, fontWeight: 600, minWidth: '38px' }}>
            {playSpeed.toFixed(2)}×
          </div>
          <input type="range" min="0.1" max="4" step="0.05" value={playSpeed}
            onChange={(e) => setPlaySpeed(parseFloat(e.target.value))}
            style={{ flex: 1, accentColor: preset.color }} />
          <button onClick={() => setPlaySpeed(1.0)}
            style={btn('#1e293b', '#94a3b8', '#334155')}>1×</button>
        </div>

        {/* Harmonic EQ */}
        <div style={{
          padding: '8px 10px', marginBottom: '8px',
          background: 'rgba(15,23,42,0.4)', border: '1px solid #1e293b', borderRadius: '2px',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', marginBottom: '6px' }}>
            <span style={{ fontSize: '9px', color: '#64748b', letterSpacing: '0.15em', fontWeight: 700 }}>
              HARMONIC EQ · per-band gain on k-index ranges
            </span>
            <button onClick={resetBands} style={{
              marginLeft: 'auto', padding: '3px 7px', background: '#1e293b', color: '#94a3b8',
              border: '1px solid #334155', borderRadius: '2px', fontSize: '9px',
              fontWeight: 700, letterSpacing: '0.08em', cursor: 'pointer', fontFamily: 'inherit',
            }}>FLAT</button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: `repeat(${EQ_BANDS.length}, 1fr)`, gap: '8px', alignItems: 'end' }}>
            {EQ_BANDS.map((band, i) => (
              <div key={band.name} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '3px' }}>
                <div style={{ fontSize: '8px', color: preset.accent, fontWeight: 600 }}>
                  {bandGains[i].toFixed(2)}×
                </div>
                <input
                  type="range" min="0" max="3" step="0.05"
                  value={bandGains[i]}
                  onChange={(e) => {
                    const v = parseFloat(e.target.value);
                    setBandGains(g => g.map((x, j) => j === i ? v : x));
                  }}
                  style={{
                    appearance: 'slider-vertical',
                    WebkitAppearance: 'slider-vertical',
                    writingMode: 'bt-lr',
                    width: '20px', height: '60px',
                    accentColor: preset.color,
                  }}
                />
                <div style={{ fontSize: '8px', color: '#64748b', textAlign: 'center', letterSpacing: '0.04em' }}>
                  {band.name}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Structural floor — high-pass in k-space */}
        <div style={{
          display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '12px',
          padding: '6px 8px', background: 'rgba(15,23,42,0.4)',
          border: '1px solid #1e293b', borderRadius: '2px',
        }}>
          <span style={{ fontSize: '9px', color: '#64748b', letterSpacing: '0.1em', minWidth: '90px' }}>STRUCT. FLOOR</span>
          <div style={{ fontSize: '9px', color: preset.accent, fontWeight: 600, minWidth: '54px' }}>
            {structFloor === 0 ? 'k≥1' : `k>${structFloor}`}
          </div>
          <input type="range" min="0" max="15" step="1" value={structFloor}
            onChange={(e) => setStructFloor(parseInt(e.target.value))}
            style={{ flex: 1, accentColor: preset.color }} />
          <div style={{ fontSize: '8px', color: '#64748b', minWidth: '110px', textAlign: 'right' }}>
            {structFloor === 0 ? 'full spectrum'
              : structFloor < 3 ? 'no gross asymmetry'
              : structFloor < 7 ? 'no body plan'
              : structFloor < 13 ? 'fine packing only'
              : 'fine detail only'}
          </div>
        </div>

        <div style={{
          fontSize: '10px', color: '#cbd5e1', padding: '7px 9px',
          background: 'rgba(15,23,42,0.6)', borderLeft: `2px solid ${preset.color}`,
          marginBottom: '12px', lineHeight: 1.5,
        }}>
          <div style={{ marginBottom: '3px' }}>
            <span style={{ color: kindColor, fontWeight: 700, letterSpacing: '0.1em' }}>
              {gen.kind.toUpperCase()}
            </span>
            <span style={{ color: '#64748b' }}> · {gen.desc}</span>
          </div>
          <div style={{ color: '#94a3b8' }}>{preset.desc}</div>
        </div>

        {/* Turing-specific parameter controls */}
        {genKey === 'turing' && (
          <div style={{
            border: `1px solid ${KIND_COLOR.emergent}`,
            borderRadius: '2px', padding: '8px 10px', marginBottom: '12px',
            background: 'rgba(167,139,250,0.04)',
          }}>
            <div style={{ fontSize: '9px', letterSpacing: '0.15em', color: KIND_COLOR.emergent, marginBottom: '6px', fontWeight: 700 }}>
              GRAY-SCOTT PARAMETERS
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(60px, 1fr))', gap: '4px', marginBottom: '8px' }}>
              {Object.entries(TURING_PRESETS).map(([k, p]) => (
                <button key={k} onClick={() => setTuringPattern(k)} style={{
                  padding: '5px 2px',
                  background: turingPattern === k ? KIND_COLOR.emergent : 'transparent',
                  color: turingPattern === k ? '#0a0d18' : KIND_COLOR.emergent,
                  border: `1px solid ${KIND_COLOR.emergent}80`,
                  borderRadius: '2px', fontSize: '9px', fontWeight: 700,
                  letterSpacing: '0.05em', cursor: 'pointer', fontFamily: 'inherit',
                }}>{p.name}</button>
              ))}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
              <span style={{ fontSize: '9px', color: '#94a3b8', minWidth: '46px' }}>F = {turingF.toFixed(4)}</span>
              <input type="range" min="0.01" max="0.08" step="0.0005" value={turingF}
                onChange={(e) => setTuringF(parseFloat(e.target.value))}
                style={{ flex: 1, accentColor: KIND_COLOR.emergent }} />
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ fontSize: '9px', color: '#94a3b8', minWidth: '46px' }}>k = {turingK.toFixed(4)}</span>
              <input type="range" min="0.04" max="0.075" step="0.0005" value={turingK}
                onChange={(e) => setTuringK(parseFloat(e.target.value))}
                style={{ flex: 1, accentColor: KIND_COLOR.emergent }} />
            </div>
            <div style={{ fontSize: '9px', color: '#64748b', marginTop: '5px', lineHeight: 1.5 }}>
              Adjust F/k while simulation runs — the pattern morphs continuously through parameter space. ↺ to re-seed.
            </div>
          </div>
        )}

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '8px', marginBottom: '8px' }}>
          <Panel label={genKey === 'turing' ? 'SIMULATION · v-concentration + sample ring' : 'GEOMETRY · structure + filtered boundary'}>
            <canvas ref={geom} style={{ width: '100%', height: '260px', display: 'block' }} />
          </Panel>
          <Panel label="WAVETABLE · ρ(θ,t) · spatial domain">
            <canvas ref={wave} style={{ width: '100%', height: '260px', display: 'block' }} />
          </Panel>
        </div>

        <Panel label="SPECTROGRAM · |X(k,t)| · harmonic content over time">
          <canvas ref={sgram} style={{ width: '100%', height: '180px', display: 'block' }} />
        </Panel>
        <div style={{ height: '8px' }} />
        <Panel label="WAVEFORM · ρ(θ) — sonified"><canvas ref={curve} style={{ width: '100%', height: '110px', display: 'block' }} /></Panel>
        <div style={{ height: '8px' }} />
        <Panel label="SPECTRUM · |X(k)| current"><canvas ref={spec} style={{ width: '100%', height: '110px', display: 'block' }} /></Panel>

        {/* Patches */}
        <div style={{
          marginTop: '14px',
          border: '1px solid #1e293b', borderRadius: '2px',
          background: 'rgba(15,23,42,0.5)',
        }}>
          <div style={{
            display: 'flex', alignItems: 'center', padding: '8px 10px',
            borderBottom: patchesOpen ? '1px solid #1e293b' : 'none',
          }}>
            <span style={{ fontSize: '9px', color: '#e2e8f0', letterSpacing: '0.15em', fontWeight: 700 }}>
              PATCHES · {patches.length}
            </span>
            <button onClick={() => setPatchesOpen(o => !o)} style={{
              marginLeft: 'auto', padding: '4px 9px', background: '#1e293b', color: '#94a3b8',
              border: '1px solid #334155', borderRadius: '2px', fontSize: '9px',
              fontWeight: 700, letterSpacing: '0.08em', cursor: 'pointer', fontFamily: 'inherit',
            }}>{patchesOpen ? '▼ HIDE' : '▶ SHOW'}</button>
          </div>
          {patchesOpen && (
            <div style={{ padding: '8px 10px' }}>
              <div style={{ display: 'flex', gap: '6px', marginBottom: '8px' }}>
                <input
                  type="text" value={notes} onChange={(e) => setNotes(e.target.value)}
                  placeholder="note for this patch (optional)…"
                  style={{
                    flex: 1, padding: '6px 8px', background: '#0a0d18',
                    border: '1px solid #334155', borderRadius: '2px',
                    fontFamily: 'inherit', fontSize: '10px', color: '#e2e8f0',
                  }}
                />
                <button onClick={savePatch}
                  style={btn(preset.color, '#0a0d18', preset.color)}>
                  ⊕ SAVE
                </button>
              </div>
              {patches.length === 0 ? (
                <div style={{ fontSize: '10px', color: '#64748b', padding: '8px 0', textAlign: 'center' }}>
                  No saved patches yet. Save interesting states to revisit them.
                </div>
              ) : (
                <div style={{ maxHeight: '200px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  {patches.map(p => {
                    const gAccent = KIND_COLOR[GENERATORS[p.genKey]?.kind || 'organic'];
                    return (
                      <div key={p.id} style={{
                        display: 'flex', alignItems: 'center', gap: '6px',
                        padding: '5px 7px', background: '#0a0d18',
                        border: '1px solid #1e293b', borderRadius: '2px',
                      }}>
                        <span style={{
                          fontSize: '8px', color: '#0a0d18', background: gAccent,
                          padding: '2px 4px', borderRadius: '1px', fontWeight: 700,
                          letterSpacing: '0.05em', minWidth: '52px', textAlign: 'center',
                        }}>{GENERATORS[p.genKey]?.name || p.genKey}</span>
                        <span style={{ fontSize: '9px', color: '#94a3b8' }}>
                          t={typeof p.stage === 'number' ? p.stage.toFixed(1) : '?'} ·{' '}
                          {p.presetKey} · {p.freq?.toFixed?.(1) || p.freq}Hz
                          {p.structFloor > 0 ? ` · k>${p.structFloor}` : ''}
                          {p.loop && p.loopEnd > p.loopStart ? ` · loop[${p.loopStart}-${p.loopEnd}] ${p.loopShape}` : ''}
                        </span>
                        {p.notes && (
                          <span style={{ fontSize: '9px', color: '#cbd5e1', fontStyle: 'italic', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                            "{p.notes}"
                          </span>
                        )}
                        <button onClick={() => loadPatch(p)} style={{
                          marginLeft: 'auto', padding: '3px 7px', background: '#1e293b',
                          color: preset.color, border: `1px solid ${preset.color}80`,
                          borderRadius: '2px', fontSize: '9px', fontWeight: 700,
                          cursor: 'pointer', fontFamily: 'inherit',
                        }}>LOAD</button>
                        <button onClick={() => deletePatch(p.id)} style={{
                          padding: '3px 6px', background: 'transparent',
                          color: '#64748b', border: '1px solid #334155',
                          borderRadius: '2px', fontSize: '9px',
                          cursor: 'pointer', fontFamily: 'inherit',
                        }}>×</button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        <div style={{
          marginTop: '14px', padding: '11px 13px',
          background: 'rgba(15,23,42,0.5)', border: '1px solid #1e293b',
          borderRadius: '2px', fontSize: '11px', color: '#94a3b8', lineHeight: 1.6,
        }}>
          <div style={{ color: '#e2e8f0', fontWeight: 600, marginBottom: '4px', fontSize: '10px', letterSpacing: '0.1em' }}>
            PHYSICS UNDERNEATH
          </div>
          <div style={{ marginBottom: '6px' }}>
            The geometric generators show what morphogenesis <em>looks like</em> — placed by rule, harmonics
            at predicted modes. <span style={{ color: KIND_COLOR.emergent, fontWeight: 700 }}>TURING</span> shows
            what morphogenesis <em>is</em> — two chemicals (activator u, inhibitor v) diffusing and reacting on
            a continuous surface. No rule places the spots; the physics selects them through mode competition.
          </div>
          <div style={{ marginBottom: '6px' }}>
            Watch the spectrogram while a Turing simulation runs. Early on, many harmonics compete (the
            "nucleating" phase). One natural wavelength wins — determined by the ratio of diffusion to
            reaction rates — and the spectrum settles into a broad peak around that wavelength. This is the
            bifurcation that gives the pattern its character. Switch patterns (SPOTS → STRIPES → WORMS) and
            watch the dominant harmonic shift.
          </div>
          <div style={{ marginBottom: '6px' }}>
            Compare the spectrogram of <strong>PHYLLO</strong> (sharp Fibonacci peaks — geometric eigenmodes)
            with <strong>TURING</strong> (broad peak around the natural wavelength — physical selection). Same
            sampling operation, fundamentally different kind of spectrum. Geometry says "here are the modes you
            could have"; physics says "here is the one you got." Real biology is both: physical chemistry running
            on a substrate whose geometry restricts which modes are accessible.
          </div>
          <div>
            <strong style={{ color: '#e2e8f0' }}>Living inside the transition.</strong> Turn on LOOP, drag the
            A and B handles directly on the timeline to set the region. Then choose the cycle shape:
            <span style={{ color: preset.accent }}> FWD</span> is a sawtooth — phrase plays, jumps back, can snap
            audibly at discrete-event boundaries. <span style={{ color: preset.accent }}>TRI</span> is ping-pong —
            A→B→A→B, reverses direction at each boundary, no jump. <span style={{ color: preset.accent }}>SIN</span>{' '}
            is smooth oscillation that lingers at A and B (the turnaround points) and moves fastest through
            the middle. Different shapes turn the same transition into different timbral phrases. Akai samplers
            from the eighties used bidirectional looping for exactly this reason — discontinuous loops snap;
            ping-pong sustains.
          </div>
        </div>
      </div>
    </div>
  );
}

function RegionTimeline({ max, playhead, start, end, color, regionSet, onChangePlayhead, onChangeStart, onChangeEnd }) {
  const trackRef = useRef(null);
  const dragRef = useRef(null);
  const TAP_ZONE = 18;

  const xToVal = (clientX) => {
    if (!trackRef.current) return 0;
    const r = trackRef.current.getBoundingClientRect();
    const f = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
    return f * max;
  };

  const pickHandle = (clientX) => {
    if (!trackRef.current) return 'play';
    const r = trackRef.current.getBoundingClientRect();
    const aX = r.left + (start / max) * r.width;
    const bX = r.left + (end / max) * r.width;
    const dA = Math.abs(clientX - aX);
    const dB = Math.abs(clientX - bX);
    if (regionSet) {
      if (dA < TAP_ZONE && dA <= dB) return 'A';
      if (dB < TAP_ZONE && dB < dA) return 'B';
    } else {
      // No region set yet — clicks set start, drags set end
      if (dA < TAP_ZONE) return 'A';
      if (dB < TAP_ZONE) return 'B';
    }
    return 'play';
  };

  const applyDrag = (handle, val) => {
    if (handle === 'A') onChangeStart(val);
    else if (handle === 'B') onChangeEnd(val);
    else onChangePlayhead(val);
  };

  const handleDown = (e) => {
    e.preventDefault();
    const handle = pickHandle(e.clientX);
    dragRef.current = handle;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch (_) {}
    const val = xToVal(e.clientX);
    // Snap to handle position so drag doesn't jump; for 'play' though we want immediate scrub
    if (handle === 'play') applyDrag(handle, val);
    // For A/B, immediate snap to click position too
    else applyDrag(handle, val);
  };

  const handleMove = (e) => {
    if (!dragRef.current) return;
    applyDrag(dragRef.current, xToVal(e.clientX));
  };

  const handleUp = (e) => {
    dragRef.current = null;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch (_) {}
  };

  const aPct = (start / max) * 100;
  const bPct = (end / max) * 100;
  const pPct = (Math.max(0, Math.min(max, playhead)) / max) * 100;

  return (
    <div
      ref={trackRef}
      onPointerDown={handleDown}
      onPointerMove={handleMove}
      onPointerUp={handleUp}
      onPointerCancel={handleUp}
      style={{
        position: 'relative',
        height: '32px',
        background: '#0a0d18',
        border: '1px solid #1e293b',
        borderRadius: '2px',
        cursor: 'pointer',
        userSelect: 'none',
        touchAction: 'none',
        marginBottom: '10px',
      }}
    >
      {/* tick row at bottom */}
      <div style={{ position: 'absolute', left: 4, right: 4, bottom: 3, height: 1, background: '#1e293b', pointerEvents: 'none' }} />

      {/* region fill */}
      {regionSet && (
        <div style={{
          position: 'absolute',
          left: `${aPct}%`, width: `${bPct - aPct}%`,
          top: 1, bottom: 1,
          background: color + '30',
          borderLeft: `1px solid ${color}80`,
          borderRight: `1px solid ${color}80`,
          pointerEvents: 'none',
        }} />
      )}

      {/* A handle */}
      <div style={{
        position: 'absolute',
        left: `${aPct}%`, marginLeft: '-5px',
        top: -2, bottom: -2,
        width: '10px',
        background: regionSet ? color : color + '60',
        borderRadius: '2px',
        boxShadow: regionSet ? `0 0 6px ${color}80` : 'none',
        pointerEvents: 'none',
      }} />
      <div style={{
        position: 'absolute',
        left: `${aPct}%`, marginLeft: '-7px',
        bottom: -14, fontSize: '8px', color: regionSet ? color : '#64748b',
        fontFamily: 'ui-monospace, monospace', letterSpacing: '0.05em',
        pointerEvents: 'none',
      }}>A</div>

      {/* B handle */}
      <div style={{
        position: 'absolute',
        left: `${bPct}%`, marginLeft: '-5px',
        top: -2, bottom: -2,
        width: '10px',
        background: regionSet ? color : color + '60',
        borderRadius: '2px',
        boxShadow: regionSet ? `0 0 6px ${color}80` : 'none',
        pointerEvents: 'none',
      }} />
      <div style={{
        position: 'absolute',
        left: `${bPct}%`, marginLeft: '-5px',
        bottom: -14, fontSize: '8px', color: regionSet ? color : '#64748b',
        fontFamily: 'ui-monospace, monospace', letterSpacing: '0.05em',
        pointerEvents: 'none',
      }}>B</div>

      {/* playhead */}
      <div style={{
        position: 'absolute',
        left: `${pPct}%`, marginLeft: '-1.5px',
        top: 0, bottom: 0,
        width: '3px',
        background: '#f8fafc',
        boxShadow: '0 0 4px rgba(255,255,255,0.5)',
        pointerEvents: 'none',
        zIndex: 2,
      }} />
    </div>
  );
}

function Panel({ label, children }) {
  return (
    <div style={{ border: '1px solid #1e293b', borderRadius: '2px', overflow: 'hidden', background: '#0a0d18' }}>
      <div style={{
        fontSize: '9px', letterSpacing: '0.15em', color: '#64748b',
        padding: '5px 8px', background: '#0f172a', borderBottom: '1px solid #1e293b',
      }}>{label}</div>
      {children}
    </div>
  );
}

const btn = (bg, fg, border) => ({
  padding: '6px 10px', background: bg, color: fg, border: `1px solid ${border}`,
  borderRadius: '2px', fontSize: '10px', fontWeight: 700, letterSpacing: '0.08em',
  cursor: 'pointer', fontFamily: 'inherit',
});
