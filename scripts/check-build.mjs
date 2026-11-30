import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { Script } from "node:vm";

assert.deepEqual(readdirSync("dist").sort(), [
  "glide-image-viewer.yml",
  "main.js",
  "style.css",
]);
const javascript = readFileSync("dist/main.js", "utf8");
new Script(javascript, { filename: "main.js" });
assert.match(javascript, /^\(function\s*\(/);
assert.doesNotMatch(
  javascript,
  /\b(?:import|require)\s*\(|react\/jsx|react\.production|react\.development/,
);
const manifest = readFileSync("dist/glide-image-viewer.yml", "utf8");
assert.match(manifest, /- main\.js/);
assert.match(manifest, /- style\.css/);
assert.match(readFileSync("dist/style.css", "utf8"), /\.glide-image-viewer/);
console.log(
  "Build verified: one IIFE, scoped CSS, manifest, and host runtime imports.",
);
