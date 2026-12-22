import { expect, open, test } from "nsh/test";

test("plays a session end to end over the v2 wire", async () => {
  const app = await open("./App.tsx");
  expect(app.texts()).toContain("engine: mock");
  expect(app.texts()).toContain("state: unavailable");

  await app.press("Start Runtime");
  await app.waitUntil(() => app.texts().some((t) => t.startsWith("← engine.ready")), {
    timeout: 5000,
  });
  expect(app.texts()).toContain("state: ready");
  expect(app.texts()).toContain("generation: 1");

  await app.press("Health Check");
  await app.waitUntil(() => app.texts().some((t) => t.startsWith("← health.ok")));

  await app.press("Start Session");
  await app.waitUntil(() => app.texts().some((t) => t.startsWith("← session.started")));
  expect(app.texts()).toContain("state: busy");
  await app.waitUntil(
    () => app.texts().some((t) => t.startsWith("← session.result completed")),
    { timeout: 5000 },
  );
  expect(app.texts()).toContain("state: ready");
  await app.waitUntil(
    () => app.texts().some((t) => t.startsWith("✓ session") && t.includes("completed")),
    { timeout: 5000 },
  );
  expect(app.texts().some((t) => t.startsWith("✓ session") && t.includes("completed"))).toBe(
    true,
  );

  await app.press("Clear Log");
  await app.press("Start Session");
  await app.waitUntil(() => app.texts().some((t) => t.startsWith("← session.started")));
  await app.press("Cancel Session");
  await app.waitUntil(
    () => app.texts().some((t) => t.startsWith("← session.result cancelled")),
    { timeout: 5000 },
  );
  await app.waitUntil(
    () => app.texts().some((t) => t.startsWith("✓ session") && t.includes("cancelled")),
    { timeout: 5000 },
  );
  expect(app.texts().filter((t) => t.startsWith("← session.failed"))).toEqual([]);

  await app.press("Start Bad Session");
  await app.waitUntil(() => app.texts().some((t) => t.startsWith("← session.result rejected")));
  expect(app.texts().some((t) => t.includes("unsupported_mode"))).toBe(true);
  expect(app.texts()).toContain("state: ready");

  await app.press("Hide Surface");
  expect(app.texts()).toContain("state: suspended");
  await app.press("Start Runtime");
  await app.waitUntil(() => app.texts().includes("state: ready"), { timeout: 5000 });
  expect(app.texts()).toContain("state: ready");
});
