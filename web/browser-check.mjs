import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { starter } from "./model.js";
const port = 18087,
  base = "http://127.0.0.1:" + port;
const server = spawn(
  "server/target/debug/daisic-server" +
    (process.platform === "win32" ? ".exe" : ""),
  [],
  {
    windowsHide: true,
    env: { ...process.env, PORT: String(port) },
    stdio: "inherit",
  },
);
let browser;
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
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.goto(base);
  await button("▶ Play").click();
  await button("■ Stop").click();
  await button("Export").click();
  async function checkWave(label) {
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      button(label).click(),
    ]);
    const bytes = await readFile(await download.path());
    assert.equal(bytes.toString("ascii", 0, 4), "RIFF");
    assert.ok(bytes.subarray(44).some((n) => n !== 0));
  }
  await checkWave("Mix WAV");
  if (process.env.DAISIC_RUSTEL) await checkWave("Rustel WAV · render on host");
  await button("Close").click();
  const song = starter();
  song.name = "Browser integration";
  let calls = 0;
  await page.route("https://openrouter.ai/api/v1/**", (route) => {
    const req = route.request();
    assert.equal(req.headers().authorization, "Bearer test-fixture");
    if (req.url().endsWith("/models"))
      return route.fulfill({ json: { data: [{ id: "test-model" }] } });
    if (req.url().endsWith("/key"))
      return route.fulfill({ json: { data: [{ id: "test-model" }] } });
    calls++;
    song.bpm = calls === 1 ? 105 : 113;
    return route.fulfill({
      json: {
        choices: [
          {
            message: {
              tool_calls: [
                {
                  function: {
                    name: "replace_song",
                    arguments: JSON.stringify(song),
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
    await page.getByText(prompt + " — 319 tokens", { exact: true }).waitFor();
  }
  await page.reload();
  await button("Song").click();
  assert.equal(
    await page.getByRole("heading", { level: 1 }).textContent(),
    song.name,
  );
  assert.equal(await page.getByLabel("Tempo").inputValue(), "113");
  // Piano roll: draw, nudge, set exact values, undo and redo.
  const notes = page.locator(".notes-area .note");
  const before = await notes.count();
  const roll = page.locator(".roll");
  await roll.evaluate((el) => {
    el.scrollIntoView({ block: "center" });
    el.scrollTop = (108 - 72) * 14 - 150; // C5 row near the middle
  });
  const box = await page.locator(".notes-area").boundingBox();
  await page.mouse.click(box.x + box.width * 0.9, box.y + (108 - 72) * 14 + 7);
  await page.waitForFunction(
    (n) => document.querySelectorAll(".notes-area .note").length === n + 1,
    before,
  );
  assert.match(await page.locator(".note.on").getAttribute("title"), /^C5 · /);
  await page.keyboard.press("ArrowUp");
  await page.waitForFunction(() =>
    document.querySelector(".note.on")?.title.startsWith("C♯5"),
  );
  await page.getByLabel("Note velocity").fill("64");
  await page.getByLabel("Note velocity").press("Enter");
  await page.waitForFunction(() =>
    document.querySelector(".note.on")?.title.endsWith("velocity 64"),
  );
  await page.getByLabel("Note length").fill("0.6");
  await page.getByLabel("Note length").press("Enter");
  await page.waitForFunction(() =>
    document.querySelector(".note.on")?.title.includes("· 0.6 beats"),
  );
  // Drag the selected note one beat earlier, then drag its right edge longer.
  const stored = () =>
    page.evaluate(() =>
      JSON.parse(
        localStorage.getItem("daisic.web.projects.v1"),
      )[0].song.tracks[0].notes.at(-1),
    );
  const placed = await stored();
  const tick = box.width / 192;
  let note = await page.locator(".note.on").boundingBox();
  await page.mouse.move(note.x + 4, note.y + 6);
  await page.mouse.down();
  await page.mouse.move(note.x + 4 - 24 * tick, note.y + 6, { steps: 4 });
  await page.mouse.up();
  assert.equal((await stored()).start, placed.start - 24);
  note = await page.locator(".note.on").boundingBox();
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
    await page.evaluate(() => localStorage.getItem("daisic.web.projects.v1")),
    /"mute":true/,
  );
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
        JSON.parse(localStorage.getItem("daisic.web.projects.v1")).at(-1).song
          .bpm,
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
    const docs = JSON.parse(localStorage.getItem("daisic.web.projects.v1"));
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
      JSON.parse(localStorage.getItem("daisic.web.projects.v1")).at(-1).song
        .bpm === 141,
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
  console.log(
    "Browser verified playback, non-silent WAV, provider fixture, two revisions, usage, persistence, piano roll editing, undo, mute and inline data editing, stale draft protection, track selection and multi-window sync.",
  );
} finally {
  await browser?.close();
  server.kill();
}
