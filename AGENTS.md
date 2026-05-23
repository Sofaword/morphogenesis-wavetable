# morphogenesis-wavetable

## Setup & dev

```bash
npm install
npm run dev        # starts on http://localhost:3000
npm run build      # outputs to dist/
npm run lint       # ESLint on src/ (flat config, ignores dist/)
npm run preview    # preview production build
```

- Vite + React 19, plain JSX (no TypeScript).
- Single-page app: `index.html` → `src/main.jsx` → `src/App.jsx` → `src/Morphogenesis.jsx` (the only real component).
- All styling is inline in `Morphogenesis.jsx` (no CSS modules/styled components). `App.css` is empty. `index.css` has a global reset.
- `window.storage` shim in `main.jsx` uses `localStorage` for patch persistence.

## App structure

- `src/Morphogenesis.jsx` (~1760 lines) — the entire instrument UI, canvas rendering, DSP, and audio.
  - 8 geometry generators (flower, phyllo, tree, apollonian, penrose, turing, cryst5, cryst8).
  - DFT/IDFT, harmonic EQ, Turing Gray-Scott reaction-diffusion simulation.
  - Web Audio API oscillator with `setPeriodicWave` for wavetable synthesis.
  - Sub-components: `RegionTimeline`, `Panel`, `btn` helper — all in the same file.
- No routing, no state management library, no module splitting.

## Ports

Dev server is hardcoded to port 3000 in `vite.config.js`.

## Lint

```bash
npm run lint
```

ESLint flat config (`eslint.config.js`): `@eslint/js` recommended + `react-hooks/recommended` + `react-refresh/vite`. Covers `*.js`, `*.jsx`. Ignores `dist/`.
