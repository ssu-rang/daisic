import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { zipSync } from "fflate";
const files = {};
function collect(path) {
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
  "node_modules/@strudel/core",
  "node_modules/@strudel/pattern",
  "node_modules/fraction.js",
  "node_modules/react",
  "node_modules/react-dom",
  "node_modules/scheduler",
])
  collect(dir);
for (const path of [
  "package.json",
  "package-lock.json",
  "index.html",
  "LICENSE",
  "README.md",
  "PROJECT.md",
  "server/Cargo.toml",
  "server/Cargo.lock",
  "Dockerfile",
  "docs/web.md",
])
  files[path] = readFileSync(path);
writeFileSync("dist/source.zip", zipSync(files));
