import type { Browser } from "playwright-core";
import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { readFile, writeFile, unlink } from "node:fs/promises";
import assert from "node:assert/strict";
import { starter } from "./model.ts";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { createHash } from "node:crypto";
const port = 18087,
  base = "http://127.0.0.1:" + port;
const server = spawn(
  (process.env.CARGO_TARGET_DIR ?? "server/target") +
    "/debug/daisic-server" +
    (process.platform === "win32" ? ".exe" : ""),
  [],
  {
    windowsHide: true,
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
    stdio: "inherit",
  },
);
let browser: Browser | undefined;
const meterFile = "test-meter-" + crypto.randomUUID() + ".js";
let meterWritten = false;
try {
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(base)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL || "msedge",
    headless: true,
  });
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await page.goto(base);
  const position = page.getByTitle("Elapsed time");
  assert.equal(await position.textContent(), "0:00.0");
  await button("▶ Play").click();
  await position.filter({ hasText: /^0:01\.\d$/ }).waitFor();
  await button("■ Stop").click();
  assert.equal(await position.textContent(), "0:00.0");
  await button("Export").click();
  async function checkWave(label: string) {
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      button(label).click(),
    ]);
    const bytes = await readFile(await download.path());
    assert.equal(bytes.toString("ascii", 0, 4), "RIFF");
    assert.ok(bytes.subarray(44).some((n) => n !== 0));
    return bytes;
  }
  const originalMix = await checkWave("Mix WAV");
  const originalLead = await checkWave("Lead WAV");
  if (process.env.DAISIC_RUSTEL)
    await checkWave("Rustel WAV · render on host");
  await button("Close").click();
  await button("Song").click();
  await button("Add track").click();
  await button("Export").click();
  assert.deepEqual(await checkWave("Mix WAV"), originalMix);
  assert.deepEqual(await checkWave("Lead WAV"), originalLead);
  await button("Close").click();
  await button("Undo").click();
  await button("Create").click();
  const song = starter();
  song.name = "Browser integration";
  let calls = 0;
  let responseGate: Promise<void> | undefined;
  await page.route("https://openrouter.ai/api/v1/**", async (route) => {
    const req = route.request();
    assert.equal(req.headers().authorization, "Bearer test-fixture");
    if (req.url().endsWith("/models"))
      return route.fulfill({ json: { data: [{ id: "test-model" }] } });
    if (req.url().endsWith("/key"))
      return route.fulfill({ json: { data: [{ id: "test-model" }] } });
    calls++;
    await responseGate;
    song.bpm = calls === 1 ? 105 : 113;
    // A test response in the agent's tool protocol: one round, then finish.
    const body = route.request().postDataJSON();
    assert.ok(body.tools.some((t: any) => t.function.name === "write_parts"));
    return route.fulfill({
      json: {
        choices: [
          {
            message: {
              tool_calls: [
                {
                  id: "call_form",
                  type: "function",
                  function: {
                    name: "set_form",
                    arguments: JSON.stringify({
                      name: song.name,
                      bpm: song.bpm,
                    }),
                  },
                },
                {
                  id: "call_finish",
                  type: "function",
                  function: {
                    name: "finish",
                    arguments: JSON.stringify({ summary: "Tempo " + song.bpm }),
                  },
                },
              ],
            },
          },
        ],
        usage: { total_tokens: 319 },
      },
    });
  });
  await button("Settings").click();
  await page.getByLabel("API key").fill("test-fixture");
  await button("Test connection").click();
  await page
    .getByText("Connected · 1 models", { exact: true })
    .last()
    .waitFor();
  await page.getByLabel("Tool-capable model").fill("test-model");
  await button("Close").click();
  for (const prompt of ["Create a lead", "Increase tempo"]) {
    await page
      .getByRole("textbox", { name: "Describe your music" })
      .fill(prompt);
    await button("Create song").click();
    await page
      .getByText(
        new RegExp("^" + prompt + " — Tempo \\d+ — 319 tokens · 1 round"),
      )
      .waitFor();
  }
  // A result computed from the old score must never overwrite another tab.
  let release!: () => void;
  responseGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const promptInput = page.getByRole("textbox", {
    name: "Describe your music",
  });
  await page.clock.install();
  await promptInput.fill("Pending edit");
  await button("Create song").click();
  await page.clock.fastForward(95000);
  assert.ok(await promptInput.isDisabled());
  const concurrent = await context.newPage();
  await concurrent.goto(base);
  await concurrent.getByRole("button", { name: "Song", exact: true }).click();
  await concurrent.getByLabel("Tempo").fill("114");
  await concurrent.getByLabel("Tempo").press("Enter");
  await page
    .getByText("Updated from another window", { exact: true })
    .waitFor();
  release();
  await page
    .getByText(
      "The project changed during generation. Send the request again.",
      { exact: true },
    )
    .waitFor();
  assert.equal(await promptInput.inputValue(), "Pending edit");
  await concurrent.close();
  await page.reload();
  await button("Song").click();
  assert.equal(
    await page.getByRole("heading", { level: 1 }).textContent(),
    song.name,
  );
  assert.equal(await page.getByLabel("Tempo").inputValue(), "114");
  // Global transport and history retain priority after a button click.
  const trackCount = await page.locator(".head").count();
  await button("Add track").click();
  await page.keyboard.press("Space");
  await button("■ Stop").waitFor();
  assert.equal(await page.locator(".head").count(), trackCount + 1);
  await page.keyboard.press("Space");
  await page.keyboard.press("Control+z");
  await page.waitForFunction(
    (n) => document.querySelectorAll(".head").length === n,
    trackCount,
  );
  await button("Edit Lead notes").click();
  // Piano roll: draw, nudge, set exact values, undo and redo.
  const notes = page.locator(".notes-area .note");
  const before = await notes.count();
  const roll = page.locator(".roll");
  await roll.evaluate((el) => {
    el.scrollIntoView({ block: "center" });
    el.scrollTop = (108 - 72) * 14 - 150; // C5 row near the middle
  });
  const box = await page.locator(".notes-area").boundingBox();
  assert.ok(box);
  await page.mouse.click(box.x + box.width * 0.9, box.y + (108 - 72) * 14 + 7);
  await page.waitForFunction(
    (n) => document.querySelectorAll(".notes-area .note").length === n + 1,
    before,
  );
  assert.match(
    (await page.locator(".note.on").getAttribute("title")) ?? "",
    /^C5 · /,
  );
  await page.keyboard.press("ArrowUp");
  await page.waitForFunction(() =>
    document.querySelector<HTMLElement>(".note.on")?.title.startsWith("C♯5"),
  );
  await page.getByLabel("Note velocity").fill("64");
  await page.getByLabel("Note velocity").press("Enter");
  await page.waitForFunction(() =>
    document
      .querySelector<HTMLElement>(".note.on")
      ?.title.endsWith("velocity 64"),
  );
  await page.getByLabel("Note length").fill("0.6");
  await page.getByLabel("Note length").press("Enter");
  await page.waitForFunction(() =>
    document
      .querySelector<HTMLElement>(".note.on")
      ?.title.includes("· 6 ticks"),
  );
  // Drag the selected note one beat earlier, then drag its right edge longer.
  const stored = () =>
    page.evaluate(() =>
      JSON.parse(
        localStorage.getItem("daisic.web.projects.v1") ?? "null",
      )[0].song.tracks[0].notes.at(-1),
    );
  const placed = await stored();
  const tick = box.width / 192;
  let note = await page.locator(".note.on").boundingBox();
  assert.ok(note);
  await page.mouse.move(note.x + 4, note.y + 6);
  await page.mouse.down();
  await page.mouse.move(note.x + 4 - 24 * tick, note.y + 6, { steps: 4 });
  await page.mouse.up();
  assert.equal((await stored()).start, placed.start - 24);
  note = await page.locator(".note.on").boundingBox();
  assert.ok(note);
  await page.mouse.move(note.x + note.width - 2, note.y + 6);
  await page.mouse.down();
  await page.mouse.move(note.x + note.width - 2 + 6 * tick, note.y + 6, {
    steps: 3,
  });
  await page.mouse.up();
  assert.equal((await stored()).length, placed.length + 6);
  await roll.focus();
  await page.keyboard.press("Delete");
  await page.waitForFunction(
    (n) => document.querySelectorAll(".notes-area .note").length === n,
    before,
  );
  await button("Undo").click();
  assert.equal(await notes.count(), before + 1);
  assert.equal((await stored()).length, placed.length + 6);
  await button("Redo").click();
  assert.equal(await notes.count(), before);
  await button("Mute Lead").click();
  assert.equal(await button("Mute Lead").getAttribute("aria-pressed"), "true");
  assert.match(
    await page.evaluate(
      () => localStorage.getItem("daisic.web.projects.v1") ?? "null",
    ),
    /"mute":true/,
  );
  await button("Undo").click();
  assert.equal(await notes.count(), before + 1);
  assert.equal(await button("Mute Lead").getAttribute("aria-pressed"), "true");
  await button("Redo").click();
  await button("Mute Lead").click();
  await button("Edit Bass notes").click();
  await page.locator(".editor h2", { hasText: "Bass" }).waitFor();
  await page.screenshot({ path: "build/web-song.png" });
  await button(song.name + " ▾").click();
  await button("Duplicate").click();
  await button(song.name + " copy ▾").click();
  page.once("dialog", (d) => d.accept());
  await button("Delete project").click();
  await button("Export").click();
  const [project] = await Promise.all([
    page.waitForEvent("download"),
    button("Project JSON").click(),
  ]);
  await button("Close").click();
  await button(song.name + " ▾").click();
  await page.locator("input[type=file]").setInputFiles(await project.path());
  await button("Code").click();
  const data = page.getByLabel("Arrangement data");
  const edited = JSON.parse(await data.inputValue());
  edited.bpm = 120;
  await data.fill(JSON.stringify(edited));
  await button("Apply changes").click();
  assert.equal(JSON.parse(await data.inputValue()).bpm, 120);
  assert.ok(await button("Apply changes").isDisabled());
  await data.fill("{");
  await page.getByRole("alert").waitFor();
  await button("Revert").click();
  // An unapplied draft must not hide or overwrite changes made in another tab.
  edited.name = "Draft name";
  await data.fill(JSON.stringify(edited));
  await button("Song").click();
  await page.getByLabel("Tempo").fill("130");
  await page.getByLabel("Tempo").press("Enter");
  await button("Code").click();
  await page.getByText("Changed elsewhere", { exact: true }).waitFor();
  assert.ok(await button("Apply changes").isDisabled());
  await data.press("Control+Enter");
  assert.equal(
    await page.evaluate(
      () =>
        JSON.parse(localStorage.getItem("daisic.web.projects.v1") ?? "null").at(
          -1,
        ).song.bpm,
    ),
    130,
  );
  await button("Revert").click();
  assert.equal(JSON.parse(await data.inputValue()).bpm, 130);
  // Text typed back to the applied data stays clean after outside changes.
  const current = await data.inputValue();
  await data.fill(current + " ");
  await data.fill(current);
  await button("Song").click();
  await page.getByLabel("Tempo").fill("131");
  await page.getByLabel("Tempo").press("Enter");
  await button("Code").click();
  assert.equal(JSON.parse(await data.inputValue()).bpm, 131);
  assert.ok(await button("Revert").isDisabled());
  // The selected track follows its name when the Code tab reorders tracks.
  await button("Song").click();
  await button("Edit Bass notes").click();
  await button("Code").click();
  const reordered = JSON.parse(await data.inputValue());
  reordered.tracks.reverse();
  await data.fill(JSON.stringify(reordered));
  await button("Apply changes").click();
  await button("Song").click();
  await page.locator(".editor h2", { hasText: "Bass" }).waitFor();
  assert.equal(await page.locator(".head.selected .name").inputValue(), "Bass");
  // A save from another window shows up here, and editing keeps working.
  const other = await context.newPage();
  await other.goto(base);
  await other.evaluate(() => {
    const docs = JSON.parse(
      localStorage.getItem("daisic.web.projects.v1") ?? "null",
    );
    docs.at(-1).song.bpm = 140;
    localStorage.setItem("daisic.web.projects.v1", JSON.stringify(docs));
  });
  await other.close();
  await page
    .getByText("Updated from another window", { exact: true })
    .waitFor();
  assert.equal(await page.getByLabel("Tempo").inputValue(), "140");
  assert.ok(await button("Undo").isDisabled());
  await page.getByLabel("Tempo").fill("141");
  await page.getByLabel("Tempo").press("Enter");
  await page.waitForFunction(
    () =>
      JSON.parse(localStorage.getItem("daisic.web.projects.v1") ?? "null").at(
        -1,
      ).song.bpm === 141,
  );
  await button("Code").click();
  await page.screenshot({ path: "build/web-code.png" });
  await button("Create").click();
  await button("Dark theme").click();
  await button("Light theme").click();
  for (const width of [390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
  }
  await page.screenshot({ path: "build/web-studio.png" });
  assert.ok(
    !(await page.evaluate(() => JSON.stringify(localStorage))).includes(
      "test-fixture",
    ),
  );
  assert.deepEqual(errors, []);
  assert.equal(
    (
      await fetch(base + "/api/chatgpt/status", {
        method: "POST",
        headers: { Origin: "https://example.com" },
      })
    ).status,
    403,
  );
  // Exercise the real loopback callback and browser flow with synthetic OpenAI responses.
  const { publicKey, privateKey } = await generateKeyPair("RS256", {
    extractable: true,
  });
  const key = await exportJWK(publicKey);
  let login: URLSearchParams;
  const chatGPTPage = await context.newPage();
  await context.route(
    "https://auth.openai.com/api/accounts/authorize?**",
    async (route) => {
      login = new URL(route.request().url()).searchParams;
      assert.equal(login.get("client_id"), "dynamic_agent_client");
      assert.equal(login.get("redirect_uri"), base + "/auth/callback");
      assert.ok(login.get("scope")?.includes("chatgpt.tokens.use.direct"));
      const returned = new URLSearchParams({
        state: login.get("state")!,
        code: "test-code",
        client_id: "oaiapp_fixture",
      });
      await route.fulfill({
        status: 302,
        headers: { Location: base + "/auth/callback?" + returned },
      });
    },
  );
  await chatGPTPage.route(
    "**/api/chatgpt/{token,jwks,models,responses,revoke}",
    async (route) => {
      const req = route.request();
      switch (req.url().split("/").at(-1)) {
        case "token": {
          const params = new URLSearchParams(req.postData()!);
          assert.equal(params.get("client_id"), "oaiapp_fixture");
          assert.equal(params.get("code"), "test-code");
          assert.equal(
            createHash("sha256")
              .update(params.get("code_verifier")!)
              .digest("base64url"),
            login.get("code_challenge"),
          );
          const idToken = await new SignJWT({
            nonce: login.get("nonce"),
            email: "fixture@example.com",
          })
            .setProtectedHeader({ alg: "RS256" })
            .setIssuer("https://auth.openai.com")
            .setAudience("oaiapp_fixture")
            .setSubject("test-subject")
            .setExpirationTime("1h")
            .sign(privateKey);
          return route.fulfill({
            json: {
              access_token: "test-chatgpt-access",
              refresh_token: "test-chatgpt-refresh",
              expires_in: 3600,
              token_type: "Bearer",
              scope: "chatgpt.tokens.use.direct",
              id_token: idToken,
            },
          });
        }
        case "jwks":
          return route.fulfill({ json: { keys: [key] } });
        case "models":
          assert.equal(
            req.headers().authorization,
            "Bearer test-chatgpt-access",
          );
          return route.fulfill({
            json: {
              models: [
                {
                  visibility: "list",
                  slug: "test-plan-model",
                  display_name: "Test plan model",
                },
                { visibility: "hide", slug: "hidden-model" },
              ],
            },
          });
        case "responses": {
          assert.equal(
            req.headers().authorization,
            "Bearer test-chatgpt-access",
          );
          const body = req.postDataJSON();
          assert.equal(body.model, "test-plan-model");
          assert.equal(body.stream, true);
          assert.equal(body.store, false);
          assert.equal(body.tools[0].tools[0].name, "set_form");
          assert.ok(!("max_output_tokens" in body));
          const response = JSON.stringify({
            type: "response.completed",
            response: {
              output: [
                {
                  type: "function_call",
                  call_id: "plan_form",
                  name: "set_form",
                  arguments: JSON.stringify({ bpm: 98 }),
                },
                {
                  type: "function_call",
                  call_id: "plan_finish",
                  name: "finish",
                  arguments: JSON.stringify({ summary: "Plan tempo" }),
                },
              ],
              usage: { total_tokens: 123 },
            },
          });
          return route.fulfill({
            contentType: "text/event-stream",
            body: "data: " + response + "\r\n\r\n",
          });
        }
        case "revoke":
          assert.equal(
            new URLSearchParams(req.postData()!).get("token"),
            "test-chatgpt-refresh",
          );
          return route.fulfill({ status: 200 });
      }
    },
  );
  await chatGPTPage.goto(base);
  const planButton = (name: string) =>
    chatGPTPage.getByRole("button", { name, exact: true });
  await planButton("Settings").click();
  await chatGPTPage
    .getByRole("combobox", { name: /Provider/ })
    .selectOption("ChatGPT plan");
  await planButton("Continue with ChatGPT").click();
  await chatGPTPage.getByText("fixture@example.com", { exact: true }).waitFor();
  await chatGPTPage
    .getByRole("option", { name: "Test plan model" })
    .waitFor({ state: "attached" });
  assert.equal(
    await chatGPTPage.getByLabel("ChatGPT model").inputValue(),
    "test-plan-model",
  );
  await planButton("Close").click();
  await chatGPTPage
    .getByRole("textbox", { name: "Describe your music" })
    .fill("Use my plan");
  await planButton("Create song").click();
  await chatGPTPage
    .getByText(/^Use my plan — Plan tempo — 123 tokens · 1 round/)
    .waitFor();
  await planButton("Settings").click();
  await planButton("Disconnect ChatGPT").click();
  await planButton("Continue with ChatGPT").waitFor();
  assert.ok(
    !(
      await chatGPTPage.evaluate(() =>
        JSON.stringify([localStorage, sessionStorage]),
      )
    ).includes("test-chatgpt-"),
  );
  await chatGPTPage.close();
  const probe = await browser.newPage({
    viewport: { width: 375, height: 800 },
    colorScheme: "light",
  });
  const fixture = starter();
  fixture.name = "W".repeat(80);
  fixture.tracks = [
    {
      name: "Tone",
      instrument: "sine",
      gain: 0.8,
      notes: [
        { pitch: 45, start: 0, length: 192, velocity: 127 },
        { pitch: 60, start: 96, length: 6, velocity: 80 },
        { pitch: 64, start: 96, length: 6, velocity: 80 },
      ],
    },
  ];
  const badRecord = { id: "broken", version: 2, song: null, history: [] };
  await probe.addInitScript(
    ({ fixture, badRecord, meterFile }) => {
      localStorage.setItem(
        "daisic.web.projects.v1",
        JSON.stringify([
          badRecord,
          { id: "healthy", version: 2, song: fixture, history: [] },
        ]),
      );
      // Sample the real transport output before it reaches the device.
      const chunks: { peak: number; jump: number }[] = [];
      Object.assign(window, { mixChunks: chunks });
      const connect = AudioNode.prototype.connect;
      AudioNode.prototype.connect = new Proxy(connect, {
        apply(original, node: AudioNode, args) {
          if (
            args[0] instanceof AudioDestinationNode &&
            node.context instanceof AudioContext
          ) {
            const ctx = node.context;
            void ctx.audioWorklet.addModule("/" + meterFile).then(() => {
              const meter = new AudioWorkletNode(ctx, "meter");
              Reflect.apply(original, node, [meter]);
              Reflect.apply(original, meter, args);
              meter.port.onmessage = (e) => chunks.push(e.data);
            });
          }
          return Reflect.apply(original, node, args);
        },
      });
    },
    { fixture, badRecord, meterFile },
  );
  await writeFile(
    "dist/" + meterFile,
    `
    class Meter extends AudioWorkletProcessor {
      previous = 0;
      process(inputs) {
        const samples = inputs[0][0];
        if (!samples) return true;
        let peak = 0, jump = 0;
        for (const sample of samples) {
          peak = Math.max(peak,Math.abs(sample));
          jump = Math.max(jump,Math.abs(sample-this.previous));
          this.previous = sample;
        }
        this.port.postMessage({peak,jump});
        return true;
      }
    }
    registerProcessor("meter",Meter);
  `,
    { flag: "wx" },
  );
  meterWritten = true;
  await probe.goto(base);
  await probe.getByRole("button", { name: fixture.name + " ▾" }).waitFor();
  assert.ok(
    await probe.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await probe.emulateMedia({ colorScheme: "dark" });
  await probe.waitForFunction(
    () => document.documentElement.dataset.theme === "dark",
  );
  await probe.getByRole("button", { name: "Song", exact: true }).click();
  assert.ok(
    await probe.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await probe.getByRole("button", { name: "▶ Play" }).click();
  await probe.getByLabel("Tone volume").scrollIntoViewIfNeeded();
  type MeterWindow = Window & { mixChunks: { peak: number; jump: number }[] };
  await probe.waitForFunction(
    () =>
      ((window as unknown as MeterWindow).mixChunks.at(-1)?.peak ?? 0) > 0.3,
  );
  const startBlock = await probe.evaluate(
    () => (window as unknown as MeterWindow).mixChunks.length,
  );
  const volume = probe.getByLabel("Tone volume");
  const slider = await volume.boundingBox();
  assert.ok(slider);
  const y = slider.y + slider.height / 2;
  await probe.mouse.move(slider.x + slider.width * 0.78, y);
  await probe.mouse.down();
  for (const fraction of [0.65, 0.5, 0.35, 0.2]) {
    await probe.mouse.move(slider.x + slider.width * fraction, y);
    await probe.waitForTimeout(55);
  }
  await probe.mouse.up();
  await probe.waitForFunction(() => {
    const peak = (window as unknown as MeterWindow).mixChunks.at(-1)?.peak ?? 0;
    return peak > 0.03 && peak < 0.23;
  });
  const blocks = await probe.evaluate(
    (i) => (window as unknown as MeterWindow).mixChunks.slice(i),
    startBlock,
  );
  assert.ok(
    blocks.length > 4 && blocks.every((b) => b.peak > 0.03 && b.jump < 0.05),
    JSON.stringify(
      blocks.filter((b) => b.peak <= 0.03 || b.jump >= 0.05).slice(0, 8),
    ),
  );
  await probe.getByRole("button", { name: "■ Stop" }).click();
  assert.deepEqual(
    await probe.evaluate(() =>
      JSON.parse(localStorage.getItem("daisic.web.projects.v1")!).find(
        (p: { id: string }) => p.id === "broken",
      ),
    ),
    badRecord,
  );
  await probe.getByRole("button", { name: "Undo", exact: true }).click();
  assert.equal(await volume.inputValue(), "0.8");
  await probe.getByRole("button", { name: "Solo Tone", exact: true }).click();
  await probe.getByRole("button", { name: fixture.name + " ▾" }).click();
  probe.once("dialog", (d) => d.accept("Named after editing"));
  await probe.getByRole("button", { name: "Rename", exact: true }).click();
  await probe.getByRole("button", { name: "Redo", exact: true }).click();
  assert.ok(Number(await volume.inputValue()) < 0.3);
  assert.equal(
    await probe
      .getByRole("button", { name: "Solo Tone", exact: true })
      .getAttribute("aria-pressed"),
    "true",
  );
  await probe.getByRole("button", { name: "Named after editing ▾" }).waitFor();
  const stems = probe.locator("[data-stem]");
  assert.notEqual(
    await stems.nth(1).evaluate((el) => el.getBoundingClientRect().left),
    await stems.nth(2).evaluate((el) => el.getBoundingClientRect().left),
  );
  await stems.nth(2).click({ force: true });
  assert.equal(await probe.getByLabel("Chord note").inputValue(), "2");
  await probe.getByLabel("Chord note").selectOption("1");
  assert.equal(await probe.getByLabel("Note pitch").inputValue(), "C4");
  await probe.getByRole("button", { name: "Settings" }).click();
  await probe.getByLabel("API key").fill("fixture");
  for (const [body, expected] of [
    ["Model is offline", "Model is offline"],
    [JSON.stringify({ detail: "No quota" }), "No quota"],
  ]) {
    await probe.route("https://openrouter.ai/api/v1/key", (route) =>
      route.fulfill({ status: 400, body }),
    );
    await probe.getByRole("button", { name: "Test connection" }).click();
    await probe
      .getByRole("dialog")
      .getByText("Provider returned HTTP 400 · " + expected)
      .waitFor();
    await probe.unroute("https://openrouter.ai/api/v1/key");
  }
  await probe.close();
  // Synthesized instruments, effects and the analysis view in a real browser.
  const kit = await browser.newPage();
  const band: typeof fixture = {
    name: "Engine",
    bpm: 110,
    bars: 2,
    key: "A minor",
    sections: [{ name: "Loop", start: 0, bars: 2, chords: "Am | F" }],
    tracks: (
      [
        ["piano", [57, 60, 64]],
        ["epiano", [69]],
        ["pad", [45, 52]],
        ["guitar", [52, 57]],
        ["synth-bass", [33]],
        ["bell", [81]],
        ["drums", [36, 38, 42]],
        ["drum-machine", [36, 39, 46]],
      ] as const
    ).map(([instrument, pitches], i) => ({
      name: instrument,
      instrument,
      gain: 0.3,
      reverb: i % 2 ? 0.4 : 0,
      delay: i % 3 ? 0 : 0.3,
      ...(i === 0
        ? {
            eq: { low: 2, mid: -1.5, high: 3, lowCut: 80 },
            compressor: { threshold: -18, ratio: 3.5, makeup: 2 },
            automation: [
              {
                target: "cutoff" as const,
                points: [
                  { tick: 0, value: 600, curve: "exponential" as const },
                  { tick: 192, value: 6000 },
                ],
              },
            ],
          }
        : {}),
      notes: pitches.flatMap((pitch, k) => [
        { pitch, start: k * 24, length: 24, velocity: 100 },
        { pitch, start: 96 + k * 12, length: 12, velocity: 70 },
      ]),
    })),
  };
  await kit.addInitScript((band) => {
    localStorage.setItem(
      "daisic.web.projects.v1",
      JSON.stringify([{ id: "band", version: 2, song: band, history: [] }]),
    );
  }, band);
  const kitErrors: string[] = [];
  kit.on("pageerror", (e) => kitErrors.push(e.message));
  await kit.goto(base);
  await kit.getByRole("button", { name: "Measure mix" }).click();
  await kit.getByText(/^Rendered mix peaks at -?\d/).waitFor();
  const peak = Number(
    /peaks at (-?[\d.]+) dBFS/.exec(
      (await kit.getByText(/^Rendered mix peaks at/).textContent()) ?? "",
    )![1],
  );
  assert.ok(peak > -40 && peak <= 0, "peak " + peak);
  await kit.getByRole("button", { name: "Export", exact: true }).click();
  const [mix] = await Promise.all([
    kit.waitForEvent("download"),
    kit.getByRole("button", { name: "Mix WAV", exact: true }).click(),
  ]);
  const mixBytes = await readFile(await mix.path());
  // Two bars at 110 BPM plus the reverb and delay tail, 16-bit stereo.
  assert.ok(mixBytes.length > 44 + ((2 * 240) / 110 + 2) * 44100 * 4);
  assert.ok(mixBytes.subarray(44).some((n) => n !== 0));
  if (process.env.DAISIC_RUSTEL) {
    const [nativeMix] = await Promise.all([
      kit.waitForEvent("download"),
      kit
        .getByRole("button", { name: "Rustel WAV · render on host", exact: true })
        .click(),
    ]);
    const nativeBytes = await readFile(await nativeMix.path());
    assert.equal(nativeBytes.toString("ascii", 0, 4), "RIFF");
    assert.ok(nativeBytes.subarray(44).some((n) => n !== 0));
    // Verify drum-only 3/4 meter native render produces real audio (not silence).
    const drumRes = await fetch(base + "/api/render", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Waltz drums",
        bpm: 112,
        bars: 2,
        meter: "3/4",
        tracks: [
          {
            name: "Drums",
            instrument: "drums",
            gain: 0.7,
            reverb: 0.2,
            eq: { low: 3, high: 2 },
            notes: [
              { pitch: 36, start: 0, length: 12, velocity: 115 },
              { pitch: 38, start: 24, length: 12, velocity: 100 },
              { pitch: 42, start: 48, length: 12, velocity: 90 },
              { pitch: 36, start: 72, length: 12, velocity: 115 },
            ],
          },
        ],
      }),
    });
    assert.equal(drumRes.status, 200);
    const drumWav = Buffer.from(await drumRes.arrayBuffer());
    assert.equal(drumWav.toString("ascii", 0, 4), "RIFF");
    assert.ok(drumWav.subarray(44).some((n) => n !== 0));
  }
  await kit.getByRole("button", { name: "Close", exact: true }).click();
  await kit.getByRole("button", { name: "▶ Play" }).click();
  await kit
    .getByTitle("Elapsed time")
    .filter({ hasText: /^0:01\.\d$/ })
    .waitFor();
  await kit.getByRole("button", { name: "■ Stop" }).click();
  await kit.getByRole("button", { name: "Song", exact: true }).click();
  // Exercise EQ drawer, Comp drawer, Automation lane and Meter selector.
  await kit.getByRole("button", { name: /^EQ/ }).click();
  await kit.getByLabel("piano EQ low").waitFor();
  await kit.getByRole("button", { name: /^Comp/ }).click();
  await kit.getByLabel("piano compressor threshold").waitFor();
  await kit.getByLabel("Lane").selectOption("cutoff");
  assert.equal(await kit.locator(".auto-point").count(), 2);
  await kit.locator(".auto-svg").scrollIntoViewIfNeeded();
  const svgBox = await kit.locator(".auto-svg").boundingBox();
  assert.ok(svgBox);
  await kit.mouse.click(svgBox.x + svgBox.width * 0.5, svgBox.y + svgBox.height * 0.4);
  await kit.waitForFunction(() => document.querySelectorAll(".auto-point").length === 3);
  await kit.getByLabel("Meter").selectOption("3/4");
  assert.match(
    await kit.evaluate(() => localStorage.getItem("daisic.web.projects.v1") ?? ""),
    /"meter":"3\/4"/,
  );
  assert.ok(
    await kit.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  );
  await kit.getByRole("button", { name: "Edit drums notes" }).click();
  await kit.locator(".keys span", { hasText: /^snare$/ }).waitFor();
  assert.deepEqual(kitErrors, []);
  await kit.close();
  console.log(
    "Browser rendered, played and measured piano, epiano, pad, guitar, synth bass, bell and both drum kits with reverb and delay.",
  );
  console.log(
    "Verified partial library recovery, 95-second generation wait, provider error details, 375px layout, live theme changes, chord selection and continuous slider audio.",
  );
  console.log("Browser verified the ChatGPT OAuth and Responses fixtures.");
  console.log(
    "Browser verified playback, non-silent WAV, provider fixture, two revisions, usage, persistence, piano roll editing, undo, mute and inline data editing, stale draft protection, track selection and multi-window sync.",
  );
} finally {
  await browser?.close();
  server.kill();
  if (meterWritten) await unlink("dist/" + meterFile);
}
