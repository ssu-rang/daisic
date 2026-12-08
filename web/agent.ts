import type { Song } from "./model.ts";
import { schema, validate } from "./model.ts";
import type { ChatGPTSession } from "./chatgpt.ts";
import contrast from "../assets/knowledge/arrangement/contrast.md?raw";
import subdivision from "../assets/knowledge/rhythm/subdivision.md?raw";
import ambient from "../assets/knowledge/genres/ambient.md?raw";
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

interface Composition {
  song: Song;
  renderWav: boolean;
  usage?: number;
  cost?: number;
}

interface AnthropicResponse {
  stop_reason?: string;
  content?: { type: string; name?: string; input?: unknown }[];
  usage: { input_tokens: number; output_tokens: number };
}

interface ChatResponse {
  choices?: {
    finish_reason?: string;
    message?: {
      tool_calls?: { function: { name: string; arguments: string } }[];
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
export async function compose(
  config: ProviderConfig,
  song: Song,
  prompt: string,
  signal: AbortSignal,
  chatGPT?: ChatGPTSession | null,
): Promise<Composition> {
  const guide = /ambient|앰비언트/i.test(prompt)
    ? ambient
    : /rhythm|beat|리듬|비트/i.test(prompt)
      ? subdivision
      : contrast;
  if (config.provider !== "ChatGPT plan" && !config.key.trim())
    throw Error("Enter a provider key in Settings.");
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
  if (config.provider === "ChatGPT plan") {
    if (!chatGPT) throw Error("Connect ChatGPT in Settings.");
    const response = await chatGPT.request("responses", signal, {
      model: config.model,
      instructions: messages[0].content,
      input: messages.slice(1),
      store: false,
      stream: true,
      parallel_tool_calls: false,
      tool_choice: "required",
      tools: [
        {
          type: "namespace",
          name: "daisic",
          description: "Edit the local music arrangement",
          tools: [{ type: "function", ...tools[0].function, strict: false }],
        },
      ],
    });
    return chatGPTArrangement(response);
  }
  const limit = Number(config.limit);
  if (!Number.isInteger(limit) || limit < 128 || limit > 128000)
    throw Error("Choose an output limit from 128 to 128000 tokens.");
  if (config.provider === "Anthropic") {
    const data = await request<AnthropicResponse>(config, "/messages", signal, {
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
    if (data.stop_reason === "max_tokens")
      throw Error(
        "Output token limit reached. Increase the limit or request fewer notes.",
      );
    const calls = data.content?.filter((c) => c.type === "tool_use");
    if (calls?.length !== 1 || calls[0].name !== "replace_song")
      throw Error("Incomplete tool call.");
    return {
      ...arrangement(calls[0].input),
      usage: data.usage.input_tokens + data.usage.output_tokens,
    };
  }
  const data = await request<ChatResponse>(
    config,
    "/chat/completions",
    signal,
    {
      model: config.model,
      messages,
      tools,
      tool_choice: { type: "function", function: { name: "replace_song" } },
      ...(config.provider === "OpenAI"
        ? { max_completion_tokens: limit }
        : { max_tokens: limit }),
    },
  );
  if (data.choices?.[0]?.finish_reason === "length")
    throw Error(
      "Output token limit reached. Increase the limit or request fewer notes.",
    );
  const calls = data.choices?.[0]?.message?.tool_calls;
  if (calls?.length !== 1 || calls[0].function.name !== "replace_song")
    throw Error("The model did not complete the arrangement tool call.");
  return {
    ...parseArrangement(calls[0].function.arguments),
    usage: data.usage?.total_tokens,
    cost: data.usage?.cost,
  };
}

async function chatGPTArrangement(response: Response): Promise<Composition> {
  if (
    !response.body ||
    !response.headers.get("Content-Type")?.startsWith("text/event-stream")
  )
    throw Error("ChatGPT did not return a response stream.");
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
          const code = event.response?.error?.code ?? event.code;
          if (
            code === "subscription_sharing_usage_limit_exceeded" ||
            code === "subscription_sharing_usage_unavailable"
          )
            throw Error(
              "ChatGPT plan usage is unavailable. Check your plan usage and Daisic access.",
            );
          throw Error("ChatGPT did not complete the arrangement.");
        }
        if (event.type !== "response.completed") continue;
        const output: unknown = event.response?.output;
        const calls = Array.isArray(output)
          ? output.filter((item) => item?.type === "function_call")
          : [];
        const tool = calls[0];
        if (
          calls.length !== 1 ||
          tool.name !== "replace_song" ||
          typeof tool.arguments !== "string"
        )
          throw Error("ChatGPT did not complete the arrangement tool call.");
        const usage = event.response.usage?.total_tokens;
        return {
          ...parseArrangement(tool.arguments),
          usage: Number.isSafeInteger(usage) && usage >= 0 ? usage : undefined,
        };
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function parseArrangement(text: string) {
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    throw Error(
      "The model returned incomplete arrangement JSON. Request fewer notes or increase the output token limit.",
    );
  }
  return arrangement(input);
}

function arrangement(input: unknown) {
  if (input === null || typeof input !== "object")
    throw Error("Invalid arrangement.");
  const { renderWav = false, ...song } = input as Record<string, unknown>;
  if (typeof renderWav !== "boolean") throw Error("Invalid render option.");
  return { song: validate(song), renderWav };
}
