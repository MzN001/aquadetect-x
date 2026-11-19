import * as THREE from "three";
import { rng } from "./scenery";

/**
 * Small tiling textures painted on a canvas at start-up, so the ground reads as asphalt, paving and
 * lawn up close without downloading image files. Each is meant to be multiplied by a material colour.
 */
function canvasTexture(size: number, paint: (g: CanvasRenderingContext2D, size: number) => void) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d")!;
  paint(g, size);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

function speckle(g: CanvasRenderingContext2D, size: number, count: number, base: number, spread: number, alpha: number, seed: number) {
  const r = rng(seed);
  for (let i = 0; i < count; i++) {
    const v = Math.round(base + (r() - 0.5) * spread);
    g.fillStyle = `rgba(${v},${v},${v},${alpha})`;
    const s = 1 + r() * 2.2;
    g.fillRect(r() * size, r() * size, s, s);
  }
}

/** Asphalt: fine aggregate grain and a few darker patches. */
export function asphaltTexture() {
  return canvasTexture(256, (g, n) => {
    g.fillStyle = "rgb(214,214,214)";
    g.fillRect(0, 0, n, n);
    const r = rng(3);
    for (let i = 0; i < 9; i++) {
      const grd = g.createRadialGradient(r() * n, r() * n, 0, r() * n, r() * n, 30 + r() * 60);
      grd.addColorStop(0, "rgba(150,150,150,0.18)");
      grd.addColorStop(1, "rgba(150,150,150,0)");
      g.fillStyle = grd;
      g.fillRect(0, 0, n, n);
    }
    speckle(g, n, 9000, 200, 110, 0.55, 5);
  });
}

/** Interlocking pavers on the sidewalks: a running bond of small blocks with dark joints. */
export function paverTexture() {
  return canvasTexture(256, (g, n) => {
    const r = rng(7);
    const rows = 12;
    const h = n / rows;
    const w = h * 2;
    for (let y = 0; y < rows; y++) {
      const shift = (y % 2) * (w / 2);
      for (let x = -w; x < n + w; x += w) {
        const v = Math.round(222 + (r() - 0.5) * 22);
        g.fillStyle = `rgb(${v},${v - 3},${v - 9})`;
        g.fillRect(x + shift + 1, y * h + 1, w - 2, h - 2);
      }
    }
    speckle(g, n, 2200, 190, 80, 0.25, 9);
  });
}

/** Irrigated lawn: mottled greens with a faint mowing stripe. */
export function grassTexture() {
  return canvasTexture(256, (g, n) => {
    g.fillStyle = "rgb(200,224,170)";
    g.fillRect(0, 0, n, n);
    for (let i = 0; i < 8; i++) {
      g.fillStyle = i % 2 ? "rgba(255,255,255,0.05)" : "rgba(0,40,0,0.04)";
      g.fillRect((i * n) / 8, 0, n / 8, n);
    }
    const r = rng(11);
    for (let i = 0; i < 7000; i++) {
      const v = r();
      g.fillStyle = `rgba(${Math.round(120 + v * 80)},${Math.round(170 + v * 60)},${Math.round(90 + v * 50)},0.5)`;
      g.fillRect(r() * n, r() * n, 1 + r() * 2, 1 + r() * 3);
    }
  });
}

/** Soft pool of lamplight, for the ground under street lamps at dusk. */
export function glowTexture() {
  return canvasTexture(128, (g, n) => {
    const grd = g.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2);
    grd.addColorStop(0, "rgba(255,255,255,1)");
    grd.addColorStop(0.35, "rgba(255,255,255,0.45)");
    grd.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = grd;
    g.fillRect(0, 0, n, n);
  });
}
