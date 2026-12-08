import type { Song } from "./model.ts";
import { MAX_BARS, MAX_TRACKS, meterOf, validate } from "./model.ts";
import type { ChatGPTSession } from "./chatgpt.ts";
import type { Doc } from "./knowledge.ts";
import { catalog, render, selectKnowledge, tokens } from "./knowledge.ts";
import type { ToolContext } from "./tools.ts";
import { execute, sectionsOf, toolSpecs } from "./tools.ts";
import { drumMap, info, instrumentInfo } from "./instruments.ts";
import { analyze } from "./analysis.ts";
import { formatPhrase, parseKey } from "./notation.ts";
export const providers = {
  OpenRouter: "https://openrouter.ai/api/v1",
  Anthropic: "https://api.anthropic.com/v1",
  Compatible: "",
  OpenAI: "https://api.openai.com/v1",
  "ChatGPT plan": "",
  Gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
};
export type Provider = keyof typeof providers;

export interface ProviderConfig {
  provider: Provider;
  endpoint: string;
  key: string;
  model: string;
  limit: number | string;
}

export interface Composition {
  song: Song;
  /** False when the model answered without changing the project. */
  changed: boolean;
  renderWav: boolean;
  summary: string;
  usage?: number;
  cost?: number;
  turns: number;
  /** One line per tool call, for the activity view and the benchmark. */
  steps: string[];
  knowledge: string[];
  /** Characters sent and received, for token estimates when usage is missing. */
  sent: number;
  received: number;
}

export interface ComposeOptions {
  knowledge?: Doc[];
  history?: string[];
  onProgress?: (step: string) => void;
  maxTurns?: number;
  /** Renders and measures the song (browser only); used once before finishing. */
  measure?: (
    song: Song,
  ) => Promise<{ peakDb: number; rmsDb: number; clipped: number }>;
}

interface AnthropicResponse {
  stop_reason?: string;
  content?: {
    type: string;
    id?: string;
    name?: string;
    input?: unknown;
    text?: string;
  }[];
  usage: {
    input_tokens: number;
    output_tokens: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
  };
}

interface ChatResponse {
  choices?: {
    finish_reason?: string;
    message?: {
      content?: string | null;
      tool_calls?: {
        id?: string;
        type?: string;
        function: { name: string; arguments: string };
      }[];
    };
  }[];
  usage?: { total_tokens?: number; cost?: number };
}

async function request<T>(
  config: ProviderConfig,
  path: string,
  signal: AbortSignal,
  body?: object,
): Promise<T> {
  let base = providers[config.provider];
  if (config.provider === "Compatible") {
    if (!URL.canParse(config.endpoint))
      throw Error("Enter a valid HTTPS API base URL.");
    const url = new URL(config.endpoint);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw Error("Enter an HTTPS base URL without credentials or parameters.");
    base = url.href.replace(/\/$/, "");
  }
  if (!base || !config.key.trim())
    throw Error("Enter a provider key in Settings.");
  const res = await fetch(base + path, {
    method: body ? "POST" : "GET",
    signal,
    redirect: "error",
    credentials: "omit",
    cache: "no-store",
    headers: {
      ...(config.provider === "Anthropic"
        ? {
            "x-api-key": config.key.trim(),
            "anthropic-version": "2023-06-01",
            "anthropic-dangerous-direct-browser-access": "true",
          }
        : { Authorization: "Bearer " + config.key.trim() }),
      "Content-Type": "application/json",
    },
    body: body && JSON.stringify(body),
  });
  if (!res.ok) {
    const body = (await res.text()).trim();
    let detail = body;
    try {
      const parsed = JSON.parse(body);
      detail =
        [
          parsed?.error?.message,
          parsed?.message,
          parsed?.detail,
          parsed?.error,
          parsed,
        ].find((v) => typeof v === "string") ?? body;
    } catch {
      /* Plain-text provider error. */
    }
    throw Error(
      "Provider returned HTTP " +
        res.status +
        (detail
          ? " · " +
            detail.replaceAll(config.key.trim(), "[redacted]").slice(0, 300)
          : ""),
    );
  }
  return res.json();
}
export async function models(config: ProviderConfig, signal: AbortSignal) {
  if (config.provider === "OpenRouter") await request(config, "/key", signal);
  return (
    await request<{ data: { id: string }[] }>(config, "/models", signal)
  ).data.map((m) => m.id);
}

// ------------------------------------------------------------------ prompt

const instrumentList = Object.entries(instrumentInfo)
  .map(([name, i]) => `- ${name}: ${i.description}`)
  .join("\n");

/** Static instructions, identical for every request so providers can cache them. */
export const system = `You are Daisic's music producer agent. You compose, arrange, design sounds and mix by calling tools that edit a real, editable DAW project: 24 ticks per quarter note, configurable time signature (4/4 default; supports 3/4, 2/4, 6/8, 12/8, 5/4, 7/8, etc.), up to ${MAX_BARS} bars and ${MAX_TRACKS} tracks. The result plays through the synthesized instruments listed below; only these instruments and the tool settings exist.

Workflow
- New piece: (1) Read the intent: mood, genre, purpose, length. Make confident choices for anything unstated; never ask questions. (2) Plan silently: tempo, meter, key or mode, form with bar counts, an energy arc, chord progressions per section, a short motif, and one clear role per track. (3) set_form with meter (if not 4/4), sections, chords and energy. (4) write_parts: harmony and bass, then drums and groove, then the melody or hook developed from the motif, then counter-lines and colour. Use chords, line, arp and drums materials for accompaniment; write melodies, hooks and riffs as notes. (5) mix: gains, pan, reverb and delay sends, cutoffs, per-track EQ/lowCut, compressor, and automation curves (e.g. filter sweeps, volume fades, send throws). (6) analyze, fix real problems, then finish.
- Revision: change only what the request touches and keep everything else. Use read to see notes before rewriting them, edit_notes or mix for small changes, write_parts only for the targeted tracks and sections. Simple requests (tempo, meter, volume, EQ, compression, automation, instrument swap, transpose, mute) need one round of calls plus finish.
- Work in few rounds: put many parts in one write_parts call and send independent calls together.
- Without a stated length, a full song is 32 to 64 bars (about 1.5 to 3 minutes) and a loop or sketch is 8 to 16 bars.

Musical standards
- Melody: grow it from a short motif through repetition, sequence and variation. Phrases of 2 to 4 bars with breaths. Chord tones on strong beats, passing and neighbour tones between. One high point per phrase, the highest in the chorus or drop. Hooks are simple, rhythmic and repeated.
- Harmony: progressions that suit the style (functional cadences, modal vamps, borrowed chords for colour). The chords material voice-leads automatically. Bass marks chord roots at changes unless an inversion or pedal is intended.
- Rhythm: an idiomatic groove with accents, ghost notes and fills into new sections; swing or humanize where the style breathes. Choose a meter (3/4 waltz, 6/8 ballad/jig, 5/4 or 7/8 odd meter) when the style calls for it.
- Arrangement: contrast sections by adding and removing layers, changing register and density. Intros and breakdowns are thinner, choruses and drops fullest. Leave space; not every track plays all the time.
- Mix: drums 0.6-0.8, bass 0.5-0.6, chords and pads 0.25-0.4, lead 0.3-0.45. Keep kick and bass centred, pan supporting parts apart. Reverb sends 0.1-0.35 for melodic parts and more for pads; delay on leads sparingly. Use cutoff, 3-band EQ/lowCut, dynamics compression and automation (volume fades, filter sweeps, send swells) to shape space and transitions.
- Analysis findings are advice. Keep deliberate tension, repetition or dissonance and say why in the summary.

Phrase text (notes material): tokens separated by spaces, NOTE[:DURATION][MARKS]. NOTE is C4, F#3, Bb5 (C4 = middle C = 60), a chord [C4,E4,G4] or r for a rest. DURATION is w h q e s t (whole to 32nd), dotted q., triplet e3, tie h~e, or a tick count; it carries over to later tokens. Marks: ! accent, ? ghost, ' staccato, @96 exact velocity. | checks a bar line. Two bars: "A4:e C5 E5:q D5:e C5 B4:q | A4:h. r:q".
Step patterns: one character per step (16ths unless grid says otherwise): x hit, X accent, o ghost, . rest, - hold; spaces and | are ignored. Line patterns use chord degrees 1 3 5 7 8 (octave) 2 4 6 9 in place of x.
Drum voices: ${Object.keys(drumMap).join(", ")}.
Instruments:
${instrumentList}

Answer the user only through finish.summary, in the language they wrote in.`;

/** Compact project description; small projects include their notes. */
export function describeProject(song: Song) {
  const meter = meterOf(song);
  const barTicks = meter.barTicks;
  const lines = [
    `"${song.name}", ${song.bpm} BPM, ${meter.label}, ${song.bars} bars${song.key ? ", key " + song.key : ""}.`,
  ];
  if (song.sections?.length)
    lines.push(
      "Sections: " +
        song.sections
          .map(
            (s) =>
              `${s.name} bars ${s.start + 1}-${s.start + s.bars}` +
              (s.chords ? ` chords "${s.chords}"` : "") +
              (s.energy !== undefined ? ` energy ${s.energy}` : ""),
          )
          .join("; "),
    );
  const total = song.tracks.reduce((a, t) => a + t.notes.length, 0);
  const flats = song.key ? !!parseKey(song.key)?.flats : false;
  lines.push("Tracks:");
  song.tracks.forEach((t, i) => {
    const eqDesc = t.eq
      ? [
          t.eq.lowCut ? `HPF ${t.eq.lowCut}Hz` : "",
          t.eq.low ? `L${t.eq.low > 0 ? "+" : ""}${t.eq.low}` : "",
          t.eq.mid ? `M${t.eq.mid > 0 ? "+" : ""}${t.eq.mid}` : "",
          t.eq.high ? `H${t.eq.high > 0 ? "+" : ""}${t.eq.high}` : "",
        ]
          .filter(Boolean)
          .join(" ")
      : "";
    const mix = [
      `gain ${t.gain}`,
      t.pan ? `pan ${t.pan}` : "",
      t.reverb ? `reverb ${t.reverb}` : "",
      t.delay ? `delay ${t.delay}` : "",
      t.cutoff ? `cutoff ${t.cutoff}` : "",
      eqDesc ? `eq ${eqDesc}` : "",
      t.compressor
        ? `comp ${t.compressor.threshold}dB ${t.compressor.ratio}:1`
        : "",
      t.automation?.length
        ? `auto ${t.automation.map((l) => l.target).join("/")}`
        : "",
      t.mute ? "muted" : "",
      t.solo ? "solo" : "",
    ]
      .filter(Boolean)
      .join(", ");
    const where = sectionsOf(song)
      .filter((s) =>
        t.notes.some(
          (n) =>
            n.start >= s.start * barTicks &&
            n.start < (s.start + s.bars) * barTicks,
        ),
      )
      .map((s) => s.name);
    lines.push(
      `${i + 1}. ${t.name} (${t.instrument}${t.role ? ", " + t.role : ""}; ${mix}): ${t.notes.length} notes` +
        (song.sections?.length
          ? ` in ${where.join(", ") || "no section"}`
          : ""),
    );
    if (total <= 96 && t.notes.length && !info(t.instrument).drums)
      lines.push(
        ...formatPhrase(t.notes, 0, song.bars * barTicks, flats, barTicks).map(
          (l) => "   " + l,
        ),
      );
  });
  return lines.join("\n");
}

function opening(song: Song, prompt: string, options: ComposeOptions) {
  const docs = options.knowledge ?? [];
  const selection = selectKnowledge(docs, prompt, song, options.history);
  const parts = [
    `Request: ${prompt}`,
    selection.task === "new"
      ? "Task: compose a new piece. The current project is an empty starter; replace it (overwrite or remove the starter tracks)."
      : "Task: revise the project below. Keep what the request does not touch.",
    "Project:\n" + describeProject(song),
  ];
  if (selection.task === "edit") {
    const issues = analyze(song).issues.filter((i) => i.level === "warn");
    if (issues.length)
      parts.push(
        "Current analysis warnings:\n" +
          issues
            .slice(0, 5)
            .map((i) => "- " + i.message)
            .join("\n"),
      );
  }
  if (options.history?.length)
    parts.push(
      "Earlier requests on this project:\n" +
        options.history
          .slice(-3)
          .map((h) => "- " + h.replace(/ — .*$/, ""))
          .join("\n"),
    );
  if (selection.docs.length)
    parts.push(
      "Guides selected for this request:\n\n" +
        selection.docs.map(render).join("\n\n"),
    );
  if (docs.length)
    parts.push(
      "More guides (load with consult):\n" + catalog(docs, selection.docs),
    );
  return { text: parts.join("\n\n"), selection };
}

// ------------------------------------------------------------------ providers

interface Call {
  id: string;
  name: string;
  args: unknown;
  /** Set when the arguments were not valid JSON. */
  bad?: string;
}
interface Turn {
  text: string;
  calls: Call[];
  truncated: boolean;
  usage?: number;
  cost?: number;
  received: number;
}
interface Conversation {
  send(signal: AbortSignal): Promise<Turn>;
  reply(results: { call: Call; text: string; error?: boolean }[]): void;
  nudge(text: string): void;
  sent: number;
}

function parseArgs(id: string, name: string, text: unknown): Call {
  if (typeof text !== "string") return { id, name, args: text };
  try {
    return { id, name, args: text.trim() ? JSON.parse(text) : {} };
  } catch {
    return { id, name, args: null, bad: text.slice(0, 80) };
  }
}

const functions = toolSpecs.map((t) => ({
  name: t.name,
  description: t.description,
  parameters: t.parameters,
}));

function chatConversation(
  config: ProviderConfig,
  user: string,
  limit: number,
): Conversation {
  const messages: object[] = [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
  const tools = functions.map((f) => ({ type: "function", function: f }));
  const c: Conversation = {
    sent: 0,
    async send(signal) {
      const body = {
        model: config.model,
        messages,
        tools,
        tool_choice: "auto",
        ...(config.provider === "OpenAI"
          ? { max_completion_tokens: limit }
          : { max_tokens: limit }),
      };
      c.sent += JSON.stringify(body).length;
      const data = await request<ChatResponse>(
        config,
        "/chat/completions",
        signal,
        body,
      );
      const choice = data.choices?.[0];
      const message = choice?.message ?? {};
      const raw = message.tool_calls ?? [];
      const calls = raw.map((t, i) =>
        parseArgs(
          t.id || "call_" + messages.length + "_" + i,
          t.function?.name,
          t.function?.arguments,
        ),
      );
      messages.push({
        role: "assistant",
        content: message.content ?? null,
        ...(raw.length
          ? {
              tool_calls: raw.map((t, i) => ({
                id: calls[i].id,
                type: "function",
                function: {
                  name: t.function.name,
                  arguments: t.function.arguments,
                },
              })),
            }
          : {}),
      });
      return {
        text: typeof message.content === "string" ? message.content : "",
        calls,
        truncated: choice?.finish_reason === "length",
        usage: data.usage?.total_tokens,
        cost: data.usage?.cost,
        received: JSON.stringify(message).length,
      };
    },
    reply(results) {
      for (const r of results)
        messages.push({
          role: "tool",
          tool_call_id: r.call.id,
          content: r.text,
        });
    },
    nudge(text) {
      messages.push({ role: "user", content: text });
    },
  };
  return c;
}

function anthropicConversation(
  config: ProviderConfig,
  user: string,
  limit: number,
): Conversation {
  const messages: { role: string; content: unknown }[] = [
    { role: "user", content: user },
  ];
  const tools = functions.map((f, i) => ({
    name: f.name,
    description: f.description,
    input_schema: f.parameters,
    ...(i === functions.length - 1
      ? { cache_control: { type: "ephemeral" } }
      : {}),
  }));
  const c: Conversation = {
    sent: 0,
    async send(signal) {
      const body = {
        model: config.model,
        system: [
          { type: "text", text: system, cache_control: { type: "ephemeral" } },
        ],
        messages,
        max_tokens: limit,
        tools,
        tool_choice: { type: "auto" },
      };
      c.sent += JSON.stringify(body).length;
      const data = await request<AnthropicResponse>(
        config,
        "/messages",
        signal,
        body,
      );
      const content = data.content ?? [];
      messages.push({ role: "assistant", content });
      const u = data.usage ?? { input_tokens: 0, output_tokens: 0 };
      return {
        text: content
          .filter((b) => b.type === "text")
          .map((b) => b.text ?? "")
          .join("\n"),
        calls: content
          .filter((b) => b.type === "tool_use")
          .map((b) => ({ id: b.id ?? "", name: b.name ?? "", args: b.input })),
        truncated: data.stop_reason === "max_tokens",
        usage:
          u.input_tokens +
          u.output_tokens +
          (u.cache_creation_input_tokens ?? 0) +
          (u.cache_read_input_tokens ?? 0),
        received: JSON.stringify(content).length,
      };
    },
    reply(results) {
      messages.push({
        role: "user",
        content: results.map((r) => ({
          type: "tool_result",
          tool_use_id: r.call.id,
          content: r.text,
          ...(r.error ? { is_error: true } : {}),
        })),
      });
    },
    nudge(text) {
      const last = messages.at(-1)!;
      if (last.role === "user" && Array.isArray(last.content))
        (last.content as object[]).push({ type: "text", text });
      else messages.push({ role: "user", content: text });
    },
  };
  return c;
}

function chatGPTConversation(
  config: ProviderConfig,
  user: string,
  session: ChatGPTSession,
): Conversation {
  const input: object[] = [{ role: "user", content: user }];
  const c: Conversation = {
    sent: 0,
    async send(signal) {
      const body = {
        model: config.model,
        instructions: system,
        input,
        store: false,
        stream: true,
        parallel_tool_calls: true,
        tool_choice: "auto",
        tools: [
          {
            type: "namespace",
            name: "daisic",
            description: "Edit the local music project",
            tools: functions.map((f) => ({
              type: "function",
              ...f,
              strict: false,
            })),
          },
        ],
      };
      c.sent += JSON.stringify(body).length;
      const result = await chatGPTResponse(
        await session.request("responses", signal, body),
      );
      const output: any[] = Array.isArray(result?.output) ? result.output : [];
      let text = "";
      const calls: Call[] = [];
      for (const item of output) {
        if (item?.type === "function_call") {
          calls.push(parseArgs(item.call_id, item.name, item.arguments));
          // Echo calls back without server item IDs: nothing is stored upstream.
          input.push({
            type: "function_call",
            call_id: item.call_id,
            name: item.name,
            arguments: item.arguments,
            ...(item.namespace ? { namespace: item.namespace } : {}),
          });
        } else if (item?.type === "message") {
          const said = (Array.isArray(item.content) ? item.content : [])
            .map((p: any) => (typeof p?.text === "string" ? p.text : ""))
            .join("");
          if (said) {
            text += said;
            input.push({ role: "assistant", content: said });
          }
        }
      }
      const usage = result?.usage?.total_tokens;
      return {
        text,
        calls,
        truncated: false,
        usage: Number.isSafeInteger(usage) && usage >= 0 ? usage : undefined,
        received: JSON.stringify(output).length,
      };
    },
    reply(results) {
      for (const r of results)
        input.push({
          type: "function_call_output",
          call_id: r.call.id,
          output: r.text,
        });
    },
    nudge(text) {
      input.push({ role: "user", content: text });
    },
  };
  return c;
}

// ------------------------------------------------------------------ agent loop

function label(call: Call, song: Song) {
  const a = (call.args ?? {}) as Record<string, any>;
  switch (call.name) {
    case "set_form":
      return a.sections
        ? "Planning the form: " +
            a.sections.map((s: any) => `${s?.name} ${s?.bars}`).join(" / ")
        : "Setting tempo, meter and key";
    case "write_parts":
      return (
        "Writing " +
        [...new Set((a.parts ?? []).map((p: any) => p?.track))].join(", ")
      );
    case "edit_notes":
      return "Editing " + (a.track === "*" ? "all tracks" : a.track);
    case "mix":
      return "Mixing " + (a.tracks ?? []).map((t: any) => t?.track).join(", ");
    case "read":
      return "Reading " + (a.tracks?.join(", ") || "the project");
    case "analyze":
      return "Checking the arrangement";
    case "consult":
      return "Reading guides: " + (a.ids ?? []).join(", ");
    case "finish":
      return "Finishing";
    default:
      return call.name + " on " + song.name;
  }
}

const warnings = (song: Song) =>
  new Set(
    analyze(song)
      .issues.filter((i) => i.level === "warn")
      .map((i) => i.code + ":" + (i.track ?? "")),
  );

export async function compose(
  config: ProviderConfig,
  song: Song,
  prompt: string,
  signal: AbortSignal,
  chatGPT?: ChatGPTSession | null,
  options: ComposeOptions = {},
): Promise<Composition> {
  if (config.provider !== "ChatGPT plan" && !config.key.trim())
    throw Error("Enter a provider key in Settings.");
  if (!config.model.trim()) throw Error("Select a tool-capable model.");
  const { text: user, selection } = opening(song, prompt, options);
  let conversation: Conversation;
  if (config.provider === "ChatGPT plan") {
    if (!chatGPT) throw Error("Connect ChatGPT in Settings.");
    conversation = chatGPTConversation(config, user, chatGPT);
  } else {
    const limit = Number(config.limit);
    if (!Number.isInteger(limit) || limit < 128 || limit > 128000)
      throw Error("Choose an output limit from 128 to 128000 tokens.");
    conversation =
      config.provider === "Anthropic"
        ? anthropicConversation(config, user, limit)
        : chatConversation(config, user, limit);
  }
  const context: ToolContext = {
    knowledge: options.knowledge ?? [],
    original: song,
  };
  const progress = options.onProgress ?? (() => {});
  const before = warnings(song);
  const steps: string[] = [];
  let working = song,
    usage: number | undefined,
    cost: number | undefined,
    received = 0,
    gated = false,
    nudged = false,
    finish: { summary: string; renderWav: boolean } | null = null,
    turns = 0,
    lastText = "";
  const maxTurns = options.maxTurns ?? 14;
  progress(
    "Reading the request" +
      (selection.docs.length
        ? " · guides: " + selection.docs.map((d) => d.id).join(", ")
        : ""),
  );
  while (!finish && turns < maxTurns) {
    signal.throwIfAborted();
    turns++;
    const turn = await conversation.send(signal);
    signal.throwIfAborted();
    received += turn.received;
    if (turn.usage !== undefined) usage = (usage ?? 0) + turn.usage;
    if (turn.cost !== undefined) cost = (cost ?? 0) + turn.cost;
    if (turn.text) lastText = turn.text;
    if (!turn.calls.length) {
      if (turn.truncated) {
        conversation.nudge(
          "Your reply hit the output token limit before any tool call completed. Continue with smaller tool calls, for example one section or a few tracks per write_parts call.",
        );
        continue;
      }
      // A plain answer: accept it once something changed, otherwise ask once for tool use.
      if (working !== song || nudged) break;
      nudged = true;
      conversation.nudge(
        "Use the tools to make the change, then call finish. If the request cannot be done, call finish and explain why in the summary.",
      );
      continue;
    }
    const results: { call: Call; text: string; error?: boolean }[] = [];
    for (const call of turn.calls) {
      if (call.bad !== undefined) {
        results.push({
          call,
          text:
            "Error: the arguments were not valid JSON" +
            (turn.truncated
              ? " because the output token limit cut them off"
              : "") +
            ". Send smaller calls. Nothing was changed by this call.",
          error: true,
        });
        steps.push(call.name + " ✗ invalid arguments");
        continue;
      }
      progress(label(call, working));
      if (call.name === "finish" && !gated) {
        // One quality gate: new warnings (and a measured render, when available) go back to the model.
        gated = true;
        const fresh = analyze(working).issues.filter(
          (i) =>
            i.level === "warn" && !before.has(i.code + ":" + (i.track ?? "")),
        );
        const notes = fresh.map((i) => "- " + i.message);
        if (options.measure && working !== song) {
          progress("Measuring the rendered mix");
          try {
            const m = await options.measure(working);
            if (m.clipped > 0 || m.peakDb > -0.5)
              notes.push(
                `- Measured render peaks at ${m.peakDb} dBFS with ${m.clipped} clipped samples; lower track gains.`,
              );
            else if (m.rmsDb < -30)
              notes.push(
                `- Measured render is quiet (RMS ${m.rmsDb} dBFS); raise track gains.`,
              );
            steps.push(`measure: peak ${m.peakDb} dBFS, RMS ${m.rmsDb} dBFS`);
          } catch {
            /* Measurement is optional. */
          }
        }
        if (notes.length && turns < maxTurns) {
          results.push({
            call,
            text:
              "Not finished yet. Analysis of your changes found:\n" +
              notes.join("\n") +
              "\nFix what is unintended with targeted calls, then call finish again (it will be accepted). If a finding is deliberate, just call finish again.",
          });
          steps.push(
            "finish → review requested (" + notes.length + " findings)",
          );
          continue;
        }
      }
      const result = execute(working, call.name, call.args, context);
      if (!result.error) working = result.song;
      if (result.finish) finish = result.finish;
      results.push({ call, text: result.text, error: result.error });
      steps.push(
        call.name +
          (result.error ? " ✗ " : " → ") +
          result.text.split("\n")[0].slice(0, 160),
      );
    }
    conversation.reply(results);
  }
  // A new piece replaces the starter: drop starter tracks the agent never touched.
  if (selection.task === "new" && working !== song) {
    const starters = new Set(song.tracks.map((t) => JSON.stringify(t)));
    const fresh = working.tracks.filter(
      (t) => !starters.has(JSON.stringify(t)),
    );
    if (
      fresh.length < working.tracks.length &&
      fresh.some((t) => t.notes.length)
    )
      working = { ...working, tracks: fresh };
  }
  const changed = JSON.stringify(working) !== JSON.stringify(song);
  if (!finish && !changed && lastText)
    return {
      song,
      changed: false,
      renderWav: false,
      summary: lastText.slice(0, 1200),
      usage,
      cost,
      turns,
      steps,
      knowledge: selection.docs.map((d) => d.id),
      sent: conversation.sent,
      received,
    };
  if (!finish && !changed)
    throw Error(
      "The model did not change the project. Try rephrasing the request.",
    );
  return {
    song: validate(working),
    changed,
    renderWav: finish?.renderWav ?? false,
    summary:
      finish?.summary ??
      (lastText.slice(0, 1200) ||
        `Stopped after ${turns} rounds; the changes so far were kept.`),
    usage,
    cost,
    turns,
    steps,
    knowledge: selection.docs.map((d) => d.id),
    sent: conversation.sent,
    received,
  };
}

// ------------------------------------------------------------------ ChatGPT plan stream

function chatGPTFailure(code: unknown, message: unknown): never {
  if (
    code === "subscription_sharing_usage_limit_exceeded" ||
    code === "subscription_sharing_usage_unavailable"
  )
    throw Error(
      "ChatGPT plan usage is unavailable. Check your plan usage and Daisic access.",
    );
  throw Error(
    "ChatGPT did not complete the request" +
      (typeof message === "string" && message
        ? ": " + message.slice(0, 300)
        : "."),
  );
}

function completed(result: any) {
  if (result?.status && result.status !== "completed")
    chatGPTFailure(result.error?.code, result.error?.message);
  return result;
}

/** Reads a Responses stream (or a plain JSON response) to the completed response. */
async function chatGPTResponse(response: Response): Promise<any> {
  const type = response.headers.get("Content-Type") ?? "";
  if (!type.startsWith("text/event-stream")) {
    // Some accounts or models answer with a complete JSON response instead of a stream.
    const text = await response.text().catch(() => "");
    if (text.length > 4 * 1024 * 1024)
      throw Error("ChatGPT's response was too large.");
    let result: any;
    try {
      result = JSON.parse(text);
    } catch {
      throw Error(
        "ChatGPT did not return a response stream (" +
          (type || "no content type") +
          (text.trim() ? ": " + text.trim().slice(0, 200) : ", empty body") +
          ").",
      );
    }
    if (result?.error) chatGPTFailure(result.error.code, result.error.message);
    return completed(result);
  }
  if (!response.body) throw Error("ChatGPT did not return a response stream.");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = "",
    received = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw Error("ChatGPT's response ended before completion.");
      received += value.length;
      if (received > 4 * 1024 * 1024)
        throw Error("ChatGPT's response was too large.");
      pending += value;
      for (
        let boundary = /\r?\n\r?\n/.exec(pending);
        boundary;
        boundary = /\r?\n\r?\n/.exec(pending)
      ) {
        const data = pending
          .slice(0, boundary.index)
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        pending = pending.slice(boundary.index + boundary[0].length);
        if (!data || data === "[DONE]") continue;
        const event = JSON.parse(data);
        if (
          event.type === "response.failed" ||
          event.type === "response.incomplete" ||
          event.type === "error"
        ) {
          chatGPTFailure(
            event.response?.error?.code ?? event.code,
            event.response?.error?.message ??
              event.message ??
              event.response?.incomplete_details?.reason,
          );
        }
        if (event.type !== "response.completed") continue;
        return completed(event.response);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/** Rough token estimate from characters, for runs without provider receipts. */
export const estimateTokens = tokens;
