/** Knowledge guides read from disk, for Node tests and the benchmark. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseDoc } from "./knowledge.ts";

export function loadKnowledge(root = "assets/knowledge") {
  return (readdirSync(root, { recursive: true }) as string[])
    .filter((f) => f.endsWith(".md") && !f.endsWith("README.md"))
    .sort()
    .map((f) => parseDoc(readFileSync(join(root, f), "utf8"), f));
}
