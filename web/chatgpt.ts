import { createLocalJWKSet, jwtVerify } from "jose";

const issuer = "https://auth.openai.com";
const resource = "https://api.openai.com/v1";
const planScope = "chatgpt.tokens.use.direct";
const registrationKey = "daisic.chatgpt.registration";
export const callbackPath = "/auth/callback";

interface Registration {
  clientId: string;
  subject: string;
}

interface Credentials {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

export interface ChatGPTSession {
  account: string;
  request: (
    operation: "models" | "responses",
    signal: AbortSignal,
    body?: object,
  ) => Promise<Response>;
  disconnect: (signal: AbortSignal) => Promise<void>;
}

const random = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
const isClientId = (value: unknown): value is string =>
  typeof value === "string" && /^oaiapp_[\w-]{1,200}$/.test(value);

function registration(): Registration | null {
  try {
    const value = JSON.parse(localStorage.getItem(registrationKey) || "null");
    return isClientId(value?.clientId) && typeof value.subject === "string"
      ? value
      : null;
  } catch {
    return null;
  }
}

function hostId() {
  const key = "daisic.chatgpt.host";
  const saved = localStorage.getItem(key);
  if (saved) return saved;
  const id = "urn:uuid:" + crypto.randomUUID();
  localStorage.setItem(key, id);
  return id;
}

function localRequest(
  operation: string,
  signal: AbortSignal,
  init?: RequestInit,
) {
  return fetch("/api/chatgpt/" + operation, {
    ...init,
    method: "POST",
    signal,
    redirect: "error",
    credentials: "omit",
    cache: "no-store",
  });
}

export async function chatGPTAvailable(signal: AbortSignal) {
  return (
    location.protocol === "http:" &&
    location.hostname === "127.0.0.1" &&
    (await localRequest("status", signal)).status === 204
  );
}

function oauthRequest(
  operation: "token" | "revoke",
  params: Record<string, string>,
  signal: AbortSignal,
) {
  return localRequest(operation, signal, { body: new URLSearchParams(params) });
}

function readCredentials(
  data: Record<string, unknown>,
  previous?: Credentials,
): Credentials {
  const { access_token, refresh_token, expires_in, scope, token_type } = data;
  if (
    typeof scope === "string"
      ? !scope.split(/\s+/).includes(planScope)
      : !previous
  )
    throw Error("Allow Daisic to use your ChatGPT plan during sign-in.");
  const refreshToken = refresh_token ?? previous?.refreshToken;
  if (
    typeof access_token !== "string" ||
    !access_token ||
    typeof refreshToken !== "string" ||
    !refreshToken ||
    typeof expires_in !== "number" ||
    !Number.isFinite(expires_in) ||
    expires_in <= 0 ||
    typeof token_type !== "string" ||
    token_type.toLowerCase() !== "bearer"
  )
    throw Error("OpenAI returned an invalid ChatGPT session.");
  return {
    accessToken: access_token,
    refreshToken,
    expiresAt: Date.now() + expires_in * 1000,
  };
}

// The popup and the studio share an origin only after OpenAI redirects back.
// A separate random channel for each attempt prevents callbacks crossing tabs.
export function relayChatGPTCallback() {
  const params = new URLSearchParams(location.search);
  history.replaceState(null, "", callbackPath);
  const state = params.get("state");
  if (!state || !/^[a-f0-9]{64}$/.test(state)) return;
  const channel = new BroadcastChannel("daisic.chatgpt." + state);
  channel.postMessage(params.toString());
  channel.close();
  window.close();
}

export async function connectChatGPT(
  signal: AbortSignal,
  newAccount = false,
): Promise<ChatGPTSession> {
  const popup = window.open(
    "about:blank",
    "_blank",
    "popup,width=550,height=720",
  );
  if (!popup) throw Error("Allow pop-ups for Daisic to connect ChatGPT.");
  popup.opener = null;
  const state = random(),
    nonce = random(),
    verifier = random();
  const redirectUri = location.origin + callbackPath;
  const channel = new BroadcastChannel("daisic.chatgpt." + state);
  try {
    const saved = newAccount ? null : registration();
    const digest = new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
    );
    const challenge = btoa(String.fromCharCode(...digest))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replace(/=+$/, "");
    const authorize = new URL(issuer + "/api/accounts/authorize");
    authorize.search = new URLSearchParams({
      client_id: saved?.clientId ?? "dynamic_agent_client",
      ...(saved ? {} : { agent_name_hint: "Daisic" }),
      ext_agent_host_id: hostId(),
      response_type: "code",
      redirect_uri: redirectUri,
      resource,
      scope: "openid profile email offline_access resource.invoke " + planScope,
      state,
      nonce,
      code_challenge_method: "S256",
      code_challenge: challenge,
    }).toString();
    signal.throwIfAborted();
    let watch: ReturnType<typeof setInterval> | undefined;
    const params = await new Promise<URLSearchParams>((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), {
        once: true,
      });
      channel.onmessage = ({ data }) => {
        if (typeof data !== "string") return;
        const result = new URLSearchParams(data);
        if (result.get("state") === state) resolve(result);
      };
      watch = setInterval(() => {
        if (popup.closed) reject(new Error("ChatGPT sign-in window closed."));
      }, 500);
      popup.location.replace(authorize.href);
    }).finally(() => clearInterval(watch));
    if (params.has("error"))
      throw Error("ChatGPT sign-in was declined or failed.");
    const issued = params.get("client_id");
    const clientId = saved?.clientId ?? issued;
    const code = params.get("code");
    if (!code || !isClientId(clientId) || (issued && issued !== clientId))
      throw Error("ChatGPT returned an incomplete or mismatched sign-in.");
    const tokenResponse = await oauthRequest(
      "token",
      {
        grant_type: "authorization_code",
        client_id: clientId,
        code,
        code_verifier: verifier,
        redirect_uri: redirectUri,
        resource,
      },
      signal,
    );
    if (!tokenResponse.ok)
      throw Error("ChatGPT sign-in could not be completed. Try again.");
    const data = await tokenResponse.json();
    let credentials: Credentials | null = readCredentials(data);
    const jwks = await localRequest("jwks", signal);
    if (!jwks.ok || typeof data.id_token !== "string")
      throw Error("Could not verify the ChatGPT account.");
    const { payload } = await jwtVerify(
      data.id_token,
      createLocalJWKSet(await jwks.json()),
      {
        algorithms: ["RS256"],
        issuer,
        audience: clientId,
        requiredClaims: ["exp", "sub", "nonce"],
      },
    );
    if (
      !payload.sub ||
      payload.nonce !== nonce ||
      (saved && saved.subject !== payload.sub)
    )
      throw Error("ChatGPT returned a mismatched account.");
    signal.throwIfAborted();
    localStorage.setItem(
      registrationKey,
      JSON.stringify({ clientId, subject: payload.sub }),
    );

    return {
      account:
        typeof payload.email === "string" ? payload.email : "ChatGPT account",
      async request(operation, signal, body) {
        if (!credentials) throw Error("Connect ChatGPT again in Settings.");
        if (credentials.expiresAt - Date.now() < 60_000) {
          const response = await oauthRequest(
            "token",
            {
              grant_type: "refresh_token",
              client_id: clientId,
              refresh_token: credentials.refreshToken,
              resource,
            },
            signal,
          );
          if (!response.ok) {
            if (response.status === 400 || response.status === 401)
              credentials = null;
            throw Error(
              "Could not renew the ChatGPT session. Reconnect in Settings.",
            );
          }
          credentials = readCredentials(await response.json(), credentials);
        }
        const response = await localRequest(operation, signal, {
          headers: {
            Authorization: "Bearer " + credentials.accessToken,
            ...(body ? { "Content-Type": "application/json" } : {}),
          },
          body: body && JSON.stringify(body),
        });
        if (response.status === 401)
          throw Error("ChatGPT session expired. Reconnect in Settings.");
        if (response.status === 429)
          throw Error("ChatGPT usage limit reached. Check your plan usage.");
        if (!response.ok)
          throw Error("ChatGPT returned HTTP " + response.status);
        return response;
      },
      async disconnect(signal) {
        const token = credentials?.refreshToken;
        credentials = null;
        if (!token) return;
        try {
          const response = await oauthRequest(
            "revoke",
            {
              token,
              token_type_hint: "refresh_token",
              client_id: clientId,
            },
            signal,
          );
          if (response.ok) return;
        } catch {}
        throw Error(
          "Disconnected in this tab. Manage remaining access in ChatGPT settings.",
        );
      },
    };
  } finally {
    channel.close();
    popup.close();
  }
}

export async function chatGPTModels(
  session: ChatGPTSession,
  signal: AbortSignal,
): Promise<{ id: string; name: string }[]> {
  const data = await (await session.request("models", signal)).json();
  if (!Array.isArray(data?.models))
    throw Error("ChatGPT returned an invalid model catalog.");
  return data.models.flatMap(
    (
      model: {
        visibility?: string;
        slug?: string;
        display_name?: string;
      } | null,
    ) =>
      model?.visibility === "list" &&
      typeof model.slug === "string" &&
      model.slug
        ? [
            {
              id: model.slug,
              name:
                typeof model.display_name === "string"
                  ? model.display_name
                  : model.slug,
            },
          ]
        : [],
  );
}
