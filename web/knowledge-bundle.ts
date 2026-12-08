/** Knowledge guides bundled by Vite for the browser studio. */
import { parseDoc } from "./knowledge.ts";

const files = import.meta.glob("../assets/knowledge/**/*.md", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

export const knowledge = Object.entries(files)
  .filter(([path]) => !path.endsWith("README.md"))
  .map(([path, text]) => parseDoc(text, path));
