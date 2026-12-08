import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { zipSync } from "fflate";
const files: Record<string, Uint8Array> = {};
function collect(path: string) {
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const child = path + "/" + entry.name;
    if (entry.isDirectory()) collect(child);
    else if (entry.isFile()) files[child] = readFileSync(child);
  }
}
for (const dir of [
  "web",
  "server/src",
  "assets/ui/fonts",
  "assets/knowledge",
  "public",
  "node_modules/@strudel/core",
  "node_modules/@strudel/pattern",
  "node_modules/fraction.js",
  "node_modules/jose",
  "node_modules/react",
  "node_modules/react-dom",
  "node_modules/scheduler",
])
  collect(dir);
for (const path of [
  "package.json",
  "package-lock.json",
  "index.html",
  "tsconfig.json",
  "LICENSE",
  "README.md",
  "PROJECT.md",
  "server/Cargo.toml",
  "server/Cargo.lock",
  "Dockerfile",
  "wrangler.jsonc",
  "docs/web.md",
])
  files[path] = readFileSync(path);
writeFileSync("dist/source.zip", zipSync(files));
