import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // React Three Fiber drives Three.js imperatively: materials, uniforms, instance buffers and
    // scratch vectors are mutated inside the render loop on purpose, outside React's data flow.
    files: ["src/components/three/**/*.{ts,tsx}"],
    rules: { "react-hooks/immutability": "off" },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Vendored and generated assets (the MapLibre worker is copied here by scripts/sync-assets.mjs).
    "public/**",
  ]),
]);

export default eslintConfig;
