import { expect, open, test, type App } from "nsh/test";

/**
 * Headless tests of the playground against the Rust mock engine
 * (`getEngineMode() === "mock"`). Selectors: `id:<testID>`, `text:<text>`,
 * or a bare string (test id, then label, then text).
 */

test("navigates across all five destinations", async () => {
  const app = await open("./App.tsx");
  // Home: Play by default.
  expect(app.texts()).toContain("8bit Adventurer");
  expect(app.texts()).toContain("Lime · Chart: TAR1412 vs HUNTER");
  expect(app.texts()).toContain("Easy 4");
  expect(app.texts()).toContain("Hard 8");
  expect(app.texts()).toContain("Extreme 14");
  expect(app.shows("id:level-card-io.cytoid.8bit_adventurer")).toBe(true);
  expect(app.shows("id:level-card-teages.offset_guide")).toBe(false);

  await app.press("id:nav-bar-tier");
  expect(app.texts()).toContain("Tier stage debug");
  expect(app.shows("id:tier-start")).toBe(true);

  await app.press("id:nav-bar-mods");
  expect(app.texts()).toContain("Mods & Mode");
  expect(app.texts()).toContain("Game Mode");
  expect(app.texts()).toContain("Standard");
  expect(app.texts()).toContain("FlipX");
  expect(app.texts()).toContain("ExHard");

  await app.press("id:nav-bar-settings");
  expect(app.texts()).toContain("Settings");
  expect(app.texts()).toContain("General");
  expect(app.texts()).toContain("Music volume");
  expect(app.texts()).toContain("Global calibration");

  await app.press("id:nav-bar-logs");
  expect(app.texts()).toContain("Unity Logs");
  expect(app.texts()).toContain("No Unity logs yet.");
  // app.dart starts the runtime at launch; the mock is ready after 150 ms.
  expect(app.texts()).toContain("engine: mock");
  await app.waitUntil(() => app.texts().includes("state: ready"), { timeout: 5000 });
  expect(app.texts()).toContain("generation: 1");
  expect(app.texts()).toContain("session: none");

  await app.press("id:nav-bar-play");
  expect(app.texts()).toContain("8bit Adventurer");
});

async function openWithSend(): Promise<{
  app: App;
  sent: Array<{ type: string; payload: any }>;
}> {
  const sent: Array<{ type: string; payload: any }> = [];
  const app = await open("./App.tsx", {
    modules: {
      "cytoid-unity-engine": {
        "UnityEngine.send": (json: string) => {
          sent.push(JSON.parse(json));
        },
      },
    },
  });
  return { app, sent };
}

async function pressSettingsTab(app: App, testID: string, label: string): Promise<void> {
  try {
    await app.press(`id:${testID}`);
  } catch {
    await app.scroll("id:settings-tab", 300);
    await app.press(`text:${label}`);
  }
}

test("plays 8bit Adventurer end to end to the result screen", async () => {
  const app = await open("./App.tsx");
  await app.press("id:level-io.cytoid.8bit_adventurer-hard");
  await app.waitUntil(() => app.shows("id:game-screen"), { timeout: 5000 });
  expect(app.texts()).toContain("MOCK ENGINE");
  await app.waitUntil(() => app.texts().includes("Clear"), { timeout: 8000 });
  const texts = app.texts();
  expect(texts.join(" | ")).toContain("8bit Adventurer · Hard 8");
  expect(texts).toContain("completed");
  expect(texts).toContain("950000");
  expect(texts).toContain("97.00%");
  expect(texts).toContain("50");
  expect(texts).toContain("0.00 ms");
  expect(texts).toContain("0 B");
  expect(app.shows("id:result-outcome")).toBe(true);
  expect(app.shows("id:result-error")).toBe(false);
  await app.press("id:result-back");
  expect(app.shows("id:level-select-screen")).toBe(true);
  expect(app.shows("id:result-screen")).toBe(false);
});

test("cancel returns to the song list without a result", async () => {
  const app = await open("./App.tsx");
  await app.press("id:level-io.cytoid.8bit_adventurer-easy");
  await app.waitUntil(() => app.shows("id:game-cancel"), { timeout: 5000 });
  await app.press("id:game-cancel");
  await app.waitUntil(() => app.shows("id:level-select-screen"), { timeout: 5000 });
  expect(app.shows("id:result-screen")).toBe(false);
  await app.wait(1500);
  expect(app.texts()).not.toContain("Clear");
});

test("mod chips enforce the exclusions and reach session.start.mods", async () => {
  const { app, sent } = await openWithSend();
  await app.press("id:nav-bar-mods");
  await app.press("id:mod-fast");
  await app.press("id:mod-slow");
  await app.press("id:mod-ap");
  await app.press("id:mod-fc");
  await app.press("id:mod-flipX");
  await app.press("id:mod-flipAll");
  await app.press("id:mod-auto");
  await app.press("id:nav-bar-play");
  await app.press("id:level-io.cytoid.8bit_adventurer-hard");
  await app.waitUntil(() => sent.length > 0, { timeout: 5000 });
  const start = sent.find((e) => e.type === "session.start")!;
  expect(start).toBeDefined();
  expect(start.payload.mods).toEqual(["flipAll", "slow", "auto"]);
  expect(start.payload.mode).toBe("ranked");
  expect(start.payload.options).toEqual({ recordPlayEvents: true });
  expect(start.payload.level.selectedDifficulty).toBe("hard");
  expect(start.payload.level.meta.id).toBe("io.cytoid.8bit_adventurer");
  expect(start.payload.level.assets.chartPath).toBe("hd.txt");
  expect(start.payload.level.assets.storyboardPath).toBe("storyboard_ez.json");
  expect(start.payload.settings.profile.language).toBe("en");
  await app.press("id:game-cancel");
  await app.waitUntil(() => app.shows("id:level-select-screen"), { timeout: 5000 });
});

test("a settings change reaches session.start.settings", async () => {
  const { app, sent } = await openWithSend();
  await app.press("id:nav-bar-settings");
  await app.press("id:set-hit-sound");
  await app.press("id:set-hit-sound-opt-2");
  await pressSettingsTab(app, "settings-tab-advanced", "Advanced");
  await app.press("id:set-native-audio");
  await app.press("id:nav-bar-play");
  await app.press("id:level-io.cytoid.8bit_adventurer-easy");
  await app.waitUntil(() => sent.length > 0, { timeout: 5000 });
  const start = sent.find((e) => e.type === "session.start")!;
  expect(start).toBeDefined();
  const s = start.payload.settings;
  expect(s.audio.hitSound).toBe("click2");
  expect(s.audio.useNativeAudio).toBe(true);
  expect(s.audio.holdHitSoundTiming).toBe("both");
  expect(s.visual.graphicsQuality).toBe("high");
  expect(s.noteStyle.hitboxSizes).toEqual({
    click: "large",
    hold: "large",
    longHold: "large",
    dragHead: "large",
    dragChild: "large",
    flick: "medium",
    cDragHead: "large",
    cDragChild: "large",
  });
  expect(s.noteStyle.ringColors.click).toBe("#FFFFFF");
  expect(s.noteStyle.fillColors.click).toBe("#35A7FF");
  expect(s.runtime).toEqual({ musicVolume: 0.85, soundEffectsVolume: 1 });
  expect(s.profile.hitTapticFeedback).toBe(true);
  expect(s.profile.menuTapticFeedback).toBe(s.profile.hitTapticFeedback);
  await app.press("id:game-cancel");
  await app.waitUntil(() => app.shows("id:level-select-screen"), { timeout: 5000 });
});

test("the hitbox segmented button reaches noteStyle.hitboxSizes", async () => {
  const { app, sent } = await openWithSend();
  await app.press("id:nav-bar-settings");
  await pressSettingsTab(app, "settings-tab-gameplay", "Gameplay");
  await app.press("text:Small >> nth=0");
  await app.press("id:nav-bar-play");
  await app.press("id:level-io.cytoid.8bit_adventurer-easy");
  await app.waitUntil(() => sent.length > 0, { timeout: 5000 });
  const start = sent.find((e) => e.type === "session.start")!;
  expect(start).toBeDefined();
  expect(start.payload.settings.noteStyle.hitboxSizes.click).toBe("small");
  await app.press("id:game-cancel");
  await app.waitUntil(() => app.shows("id:level-select-screen"), { timeout: 5000 });
});

test("tier debug validates maxHealth and launches a tier session", async () => {
  const app = await open("./App.tsx");
  await app.press("id:nav-bar-tier");
  await app.clear("id:tier-max-health");
  await app.type("id:tier-max-health", "0");
  await app.press("id:tier-start");
  await app.waitUntil(() => app.texts().includes("maxHealth must be a positive number."), {
    timeout: 5000,
  });
  expect(app.shows("id:tier-start")).toBe(true);
  await app.waitUntil(() => !app.texts().includes("maxHealth must be a positive number."), {
    timeout: 6000,
  });
  await app.clear("id:tier-max-health");
  await app.type("id:tier-max-health", "1000");
  await app.clear("id:tier-stage-index");
  await app.press("id:tier-start");
  await app.waitUntil(() => app.texts().includes("stageIndex must be a non-negative integer."), {
    timeout: 5000,
  });
  await app.waitUntil(() => !app.texts().includes("stageIndex must be a non-negative integer."), {
    timeout: 6000,
  });
  await app.type("id:tier-stage-index", "0");
  await app.press("id:tier-start");
  await app.waitUntil(() => app.texts().includes("Clear"), { timeout: 8000 });
  const texts = app.texts();
  expect(texts).toContain("Final health");
  expect(texts).toContain("595.0 / 1000");
  expect(texts).toContain("Ending combo");
  expect(texts).toContain("50");
  expect(texts).toContain("Tier id");
  expect(texts).toContain("example-tier");
  expect(texts).toContain("Stage index");
  expect(texts).toContain("0");
  expect(texts).toContain("8bit Adventurer · Extreme 14");
  await app.press("id:result-back");
  expect(app.shows("id:tier-start")).toBe(true);
});

test("the Tier form keeps its values across a play and back", async () => {
  const app = await open("./App.tsx");
  await app.press("id:nav-bar-tier");
  await app.clear("id:tier-id");
  await app.type("id:tier-id", "stage-two");
  await app.clear("id:tier-max-health");
  await app.type("id:tier-max-health", "500");
  expect(app.value("id:tier-id")).toBe("stage-two");

  // A play unmounts Home (the game route replaces it) and ends on the result route.
  await app.press("id:tier-start");
  await app.waitUntil(() => app.shows("id:result-outcome"), { timeout: 8000 });
  expect(app.texts().join(" | ")).toContain("/ 500");

  // Back on the Tier screen: the user's inputs are still there.
  await app.press("id:result-back");
  expect(app.shows("id:tier-start")).toBe(true);
  expect(app.value("id:tier-id")).toBe("stage-two");
  expect(app.value("id:tier-max-health")).toBe("500");
});

test("tier debug refuses fractional and malformed numbers instead of truncating them", async () => {
  const { app, sent } = await openWithSend();
  await app.press("id:nav-bar-tier");

  // `parseInt("2.9")` used to launch stage 2.
  await app.clear("id:tier-stage-index");
  await app.type("id:tier-stage-index", "2.9");
  await app.press("id:tier-start");
  await app.waitUntil(() => app.texts().includes("stageIndex must be a non-negative integer."), {
    timeout: 5000,
  });
  expect(app.shows("id:tier-start")).toBe(true);
  expect(app.shows("id:game-screen")).toBe(false);
  expect(sent.filter((e) => e.type === "session.start")).toEqual([]);

  // `parseFloat("1.2.3")` used to launch with maxHealth 1.2.
  await app.clear("id:tier-max-health");
  await app.type("id:tier-max-health", "1.2.3");
  await app.press("id:tier-start");
  await app.waitUntil(() => app.texts().includes("maxHealth must be a non-negative number."), {
    timeout: 5000,
  });
  expect(app.shows("id:tier-start")).toBe(true);
  expect(app.shows("id:game-screen")).toBe(false);
  expect(sent.filter((e) => e.type === "session.start")).toEqual([]);
});

test("the logs tab shows logs.batch entries and clears them", async () => {
  const app = await open("./App.tsx");
  await app.press("id:level-io.cytoid.8bit_adventurer-hard");
  await app.waitUntil(() => app.texts().includes("Clear"), { timeout: 8000 });
  await app.press("id:result-back");
  await app.press("id:nav-bar-logs");
  const texts = app.texts();
  expect(texts).toContain("WARNING");
  expect(texts).toContain("ERROR");
  expect(texts).toContain("DEBUG");
  expect(texts).toContain("Mock Unity: Unity artifact not mounted");
  expect(texts).toContain("Mock Unity: storyboard texture cache miss");
  expect(texts).toContain("Mock runtime accepted session");
  expect(texts.join(" | ")).toContain("MockGameCoreBridge::session_start");
  expect(texts.indexOf("Mock Unity: Unity artifact not mounted")).toBeLessThan(
    texts.indexOf("Mock runtime accepted session"),
  );
  expect(app.enabled("id:logs-clear")).toBe(true);
  await app.press("id:logs-clear");
  expect(app.texts()).toContain("No Unity logs yet.");
  expect(app.texts().filter((t) => t === "ERROR").length).toBe(0);
  expect(app.enabled("id:logs-clear")).toBe(false);
});

test("the runtime strip starts the runtime and answers a health check", async () => {
  const app = await open("./App.tsx");
  await app.press("id:nav-bar-logs");
  await app.waitUntil(() => app.texts().includes("state: ready"), { timeout: 5000 });
  const texts = app.texts();
  expect(texts).toContain("engine: mock");
  expect(texts).toContain("generation: 1");
  expect(texts).toContain("session: none");
  await app.press("id:runtime-start");
  expect(app.texts()).toContain("state: ready");
  await app.press("id:runtime-health");
  await app.wait(200);
  expect(app.texts()).toContain("state: ready");
});

test("global calibration writes the returned base offset and returns to settings", async () => {
  const app = await open("./App.tsx");
  await app.press("id:nav-bar-settings");
  await app.press("id:set-global-calibration");
  await app.waitUntil(() => app.shows("id:game-screen"), { timeout: 5000 });
  await app.waitUntil(() => app.texts().includes("Global calibration set to 0.000 s"), {
    timeout: 8000,
  });
  expect(app.shows("id:set-global-calibration")).toBe(true);
  expect(app.shows("id:result-screen")).toBe(false);
});

test("a materialization failure ends on the result screen with example_session_error", async () => {
  const app = await open("./App.tsx", {
    modules: {
      "cytoid-unity-engine": {
        "UnityEngine.materializeAssetDir": () => {
          throw new Error("Asset not found for 'levels/io.cytoid.8bit_adventurer'");
        },
      },
    },
  });
  await app.press("id:level-io.cytoid.8bit_adventurer-hard");
  await app.waitUntil(() => app.texts().includes("Session Ended"), { timeout: 8000 });
  const texts = app.texts();
  expect(texts).toContain("rejected");
  expect(texts.join(" | ")).toContain("Asset not found for 'levels/io.cytoid.8bit_adventurer'");
  await app.press("id:result-back");
  expect(app.shows("id:level-select-screen")).toBe(true);
});

// Lifecycle regressions (cancel during the handoff, a cancelled session's late result)
// live in src/app_state.test.ts: `nsh test` steps wait for pending native calls to
// settle before the next input, so a handoff parked inside `showGameSurface()` or
// `waitForReady()` cannot be cancelled from a UI step; the state machine's fake-
// engine tests drive those exact sequences deterministically instead.
