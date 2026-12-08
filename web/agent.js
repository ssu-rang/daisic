import { schema, validate } from "./model.js";
import contrast from "../assets/knowledge/arrangement/contrast.md?raw";
import subdivision from "../assets/knowledge/rhythm/subdivision.md?raw";
import ambient from "../assets/knowledge/genres/ambient.md?raw";
export const providers = {
  OpenRouter: "https://openrouter.ai/api/v1",
  Anthropic: "https://api.anthropic.com/v1",
  Compatible: "",
  OpenAI: "https://api.openai.com/v1",
  Gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
};
async function request(config, path, signal, body) {
  let base = providers[config.provider];
  if (config.provider === "Compatible") {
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
            "x-api-key": config.key,
            "anthropic-version": "2023-06-01",
            "anthropic-dangerous-direct-browser-access": "true",
          }
        : { Authorization: "Bearer " + config.key }),
      "Content-Type": "application/json",
    },
    body: body && JSON.stringify(body),
  });
  if (!res.ok) throw Error("Provider returned HTTP " + res.status);
  return res.json();
}
export async function models(config, signal) {
  if (config.provider === "OpenRouter") await request(config, "/key", signal);
  return (await request(config, "/models", signal)).data.map((m) => m.id);
}
export async function compose(config, song, prompt, signal) {
  const guide = /ambient|앰비언트/i.test(prompt)
    ? ambient
    : /rhythm|beat|리듬|비트/i.test(prompt)
      ? subdivision
      : contrast;
  if (!config.model.trim()) throw Error("Select a tool-capable model.");
  const messages = [
    {
      role: "system",
      content:
        "Arrange a coherent piece in 4/4. Plan a harmonic arc, contrast registers, leave rests, balance voices. Use replace_song exactly once. Time is counted in ticks: 24 per beat, 96 per bar, and every note must end by bars × 96. Each note has a MIDI pitch, a start tick, a length in ticks and a velocity from 1 to 127; overlapping notes in one track form chords. A sixteenth note is 6 ticks, an eighth 12, a quarter 24. Pan runs from -1 (left) to 1 (right). Keep mute and solo as they are unless asked. Preserve unaffected parts when editing. Set renderWav true only when the user requests an audio file. " +
        guide,
    },
    { role: "user", content: JSON.stringify({ song, request: prompt }) },
  ];
  const tools = [
    {
      type: "function",
      function: {
        name: "replace_song",
        description: "Install the finished arrangement",
        parameters: {
          ...schema,
          properties: { ...schema.properties, renderWav: { type: "boolean" } },
        },
      },
    },
  ];
  const limit = Number(config.limit);
  if (!Number.isInteger(limit) || limit < 128 || limit > 16000)
    throw Error("Choose an output limit from 128 to 16000 tokens.");
  if (config.provider === "Anthropic") {
    const data = await request(config, "/messages", signal, {
      model: config.model,
      system: messages[0].content,
      messages: messages.slice(1),
      max_tokens: limit,
      tools: [
        {
          name: "replace_song",
          description: tools[0].function.description,
          input_schema: tools[0].function.parameters,
        },
      ],
      tool_choice: {
        type: "tool",
        name: "replace_song",
        disable_parallel_tool_use: true,
      },
    });
    const calls = data.content?.filter((c) => c.type === "tool_use");
    if (calls?.length !== 1 || calls[0].name !== "replace_song")
      throw Error("Incomplete tool call.");
    return {
      ...arrangement(calls[0].input),
      usage: data.usage.input_tokens + data.usage.output_tokens,
    };
  }
  const data = await request(config, "/chat/completions", signal, {
    model: config.model,
    messages,
    tools,
    tool_choice: { type: "function", function: { name: "replace_song" } },
    ...(config.provider === "OpenAI"
      ? { max_completion_tokens: limit }
      : { max_tokens: limit }),
  });
  const calls = data.choices?.[0]?.message?.tool_calls;
  if (calls?.length !== 1 || calls[0].function.name !== "replace_song")
    throw Error("The model did not complete the arrangement tool call.");
  return {
    ...arrangement(JSON.parse(calls[0].function.arguments)),
    usage: data.usage?.total_tokens,
    cost: data.usage?.cost,
  };
}
function arrangement({ renderWav = false, ...song }) {
  if (typeof renderWav !== "boolean") throw Error("Invalid render option.");
  return { song: validate(song), renderWav };
}
