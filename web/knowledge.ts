/**
 * Music knowledge as small Markdown guides with front matter. A cheap
 * deterministic selector preloads the guides that match the request, the
 * project and its recent history; the full catalog travels with the request so
 * the model can load anything else with the consult tool, in any language.
 */
import type { Song } from "./model.ts";
import { info } from "./instruments.ts";

export interface Doc {
  id: string;
  title: string;
  summary: string;
  keywords: string[];
  related: string[];
  /** "new" guides help when composing from scratch, "edit" ones when revising. */
  applies: "new" | "edit" | "any";
  body: string;
}

export function parseDoc(text: string, path = ""): Doc {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) throw Error(`Knowledge file ${path} lacks front matter.`);
  const fields: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i > 0) fields[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  const list = (v = "") =>
    v
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  if (!fields.id || !fields.title || !fields.summary)
    throw Error(`Knowledge file ${path} needs id, title and summary.`);
  return {
    id: fields.id,
    title: fields.title,
    summary: fields.summary,
    keywords: list(fields.keywords).map((k) => k.toLowerCase()),
    related: list(fields.related),
    applies:
      fields.applies === "new" || fields.applies === "edit"
        ? fields.applies
        : "any",
    body: m[2].trim(),
  };
}

/** Rough token count: about four characters per token for this content. */
export const tokens = (text: string) => Math.ceil(text.length / 4);

function matches(text: string, keyword: string) {
  if (/^[a-z0-9 &'+-]+$/.test(keyword) && keyword.length <= 4) {
    const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`).test(text);
  }
  return text.includes(keyword);
}

export interface Selection {
  docs: Doc[];
  /** Why each guide was chosen, for display and tests. */
  reasons: Record<string, string>;
  task: "new" | "edit";
}

/** Composing from scratch when the project holds the starter or almost nothing. */
export function taskOf(song: Song): "new" | "edit" {
  const notes = song.tracks.reduce((a, t) => a + t.notes.length, 0);
  return notes <= 24 && song.bars <= 2 && !song.sections?.length
    ? "new"
    : "edit";
}

export function selectKnowledge(
  docs: Doc[],
  request: string,
  song: Song,
  history: string[] = [],
  budget = 2600,
): Selection {
  const task = taskOf(song);
  const text = request.toLowerCase().normalize("NFC");
  const past = history.slice(-4).join(" ").toLowerCase();
  // The project itself is evidence too: its instruments and roles.
  const state = song.tracks
    .map(
      (t) =>
        `${t.instrument} ${t.role ?? ""} ${info(t.instrument).drums ? "drums" : ""}`,
    )
    .join(" ");
  const scores = new Map<string, number>(),
    reasons: Record<string, string> = {};
  for (const d of docs) {
    let score = 0;
    const hits: string[] = [];
    for (const k of d.keywords) {
      if (matches(text, k)) {
        score += 3;
        hits.push(k);
      } else if (past && matches(past, k)) score += 2;
    }
    // A named genre is the most informative single cue.
    if (d.id.startsWith("genre/"))
      score = hits.length ? Math.min(score, 6) + 3 : Math.min(score, 5);
    else score = Math.min(score, 6);
    if (d.applies === task) score += d.id.startsWith("core/") ? 5 : 2;
    if (d.applies !== "any" && d.applies !== task) score -= 4;
    if (state && d.keywords.some((k) => k.length > 3 && state.includes(k)))
      score += 0.5;
    if (score > 0) {
      scores.set(d.id, score);
      if (hits.length)
        reasons[d.id] = "request mentions " + hits.slice(0, 3).join(", ");
      else if (d.applies === task)
        reasons[d.id] = task === "new" ? "new composition" : "revision";
      else reasons[d.id] = "recent history or project";
    }
  }
  // Related guides inherit part of their neighbours' relevance.
  for (const d of docs) {
    const own = scores.get(d.id);
    if (!own || own < 3) continue;
    for (const r of d.related) {
      const before = scores.get(r) ?? 0;
      const boost = Math.min(2.5, own * 0.3);
      if (before < boost * 2) {
        scores.set(r, before + boost);
        reasons[r] ??= "related to " + d.id;
      }
    }
  }
  // Abstract requests with no musical vocabulary lean on the mood guide.
  const genres = [...scores.keys()].filter(
    (id) => id.startsWith("genre/") && scores.get(id)! >= 3,
  );
  if (task === "new" && !genres.length) {
    scores.set(
      "composition/emotion",
      (scores.get("composition/emotion") ?? 0) + 4,
    );
    reasons["composition/emotion"] ??=
      "no genre named: translate mood into music";
  }
  const ranked = docs
    .filter((d) => (scores.get(d.id) ?? 0) >= 2)
    .sort((a, b) => scores.get(b.id)! - scores.get(a.id)!);
  const chosen: Doc[] = [];
  let used = 0,
    genreCount = 0;
  for (const d of ranked) {
    const cost = tokens(d.body);
    if (used + cost > budget || chosen.length >= 6) continue;
    if (d.id.startsWith("genre/") && ++genreCount > 3) continue;
    chosen.push(d);
    used += cost;
  }
  return {
    docs: chosen,
    reasons: Object.fromEntries(
      chosen.map((d) => [d.id, reasons[d.id] ?? "relevant"]),
    ),
    task,
  };
}

/** One line per guide not already included. */
export function catalog(docs: Doc[], exclude: Doc[] = []) {
  const skip = new Set(exclude.map((d) => d.id));
  return docs
    .filter((d) => !skip.has(d.id))
    .map((d) => `${d.id}: ${d.summary}`)
    .join("\n");
}

export const render = (d: Doc) => `## ${d.title} [${d.id}]\n${d.body}`;

export function consult(docs: Doc[], ids: string[], budget = 4000) {
  const out: string[] = [],
    missing: string[] = [];
  let used = 0;
  for (const id of ids.slice(0, 6)) {
    const d =
      docs.find((d) => d.id === id.trim()) ??
      docs.find((d) => d.id.endsWith("/" + id.trim()));
    if (!d) {
      missing.push(id);
      continue;
    }
    const text = render(d);
    if (used + tokens(text) > budget) {
      out.push(
        `(${d.id} skipped to keep the context small; request it on its own.)`,
      );
      continue;
    }
    out.push(text);
    used += tokens(text);
  }
  if (missing.length)
    out.push(
      "Unknown ids: " + missing.join(", ") + ". Use ids from the catalog.",
    );
  return out.join("\n\n");
}
