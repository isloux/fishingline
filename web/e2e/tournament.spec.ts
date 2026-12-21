import { expect, test, type Browser, type Page } from "@playwright/test";
import { BOSS_KEY, DIRECTOR_KEY } from "./keys.mjs";

const PASSWORD = "a long password";
const button = (p: Page, name: string | RegExp) => p.getByRole("button", { name, exact: typeof name === "string" });
const text = (p: Page, s: string | RegExp) => expect(p.getByText(s).filter({ visible: true }).first()).toBeVisible();

test("a whole tournament, on a bad connection", async ({ browser }, info) => {
  const zk = info.project.name === "zksync";
  const baseURL = info.project.use.baseURL!;
  const shot = async (p: Page, name: string) => {
    if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/${info.project.name}-${name}.png`, fullPage: true });
  };

  async function person(b: Browser, name: string, key?: string): Promise<Page> {
    const context = await b.newContext({ baseURL, locale: "en-GB", viewport: { width: 390, height: 800 } });
    const p = await context.newPage();
    p.on("pageerror", (e) => console.log(`[${name}]`, e.message));
    await p.goto("/account");
    if (zk) {
      if (key) {
        await p.getByLabel("Key", { exact: true }).fill(key);
        await button(p, "Use this key").click();
      } else await button(p, "Create my key").click();
      await p.getByLabel("Username").fill(name);
      await button(p, "Choose this username").click();
    } else {
      if (name !== "boss") await button(p, "I have no account yet").click();
      await p.getByLabel("Username").fill(name);
      await p.getByLabel("Password").fill(PASSWORD);
      await p.locator("form button.main").click();
    }
    await text(p, `Signed in as ${name}`);
    return p;
  }
  const confirm = async (p: Page, name: string) => {
    await button(p, name).click();
    await button(p, "Confirm").click();
    await expect(button(p, "Confirm")).toHaveCount(0);
  };
  const bust = async (p: Page, out: string, by: string) => {
    await button(p, out).click();
    await button(p, by).click();
    await button(p, "Confirm").click();
  };

  const boss = await person(browser, "boss", BOSS_KEY);
  const [dir, ann, bob, cat, dan] = await Promise.all([
    person(browser, "director", DIRECTOR_KEY),
    ...["ann", "bob", "cat", "dan"].map((n) => person(browser, n)),
  ]);

  // The superuser opens a season and a tournament.
  await boss.goto("/admin");
  await boss.getByRole("tab", { name: "Season" }).click();
  await boss.locator("form", { hasText: "From" }).getByRole("button", { name: "Create" }).click();
  await text(boss, "Season 1");
  await boss.getByRole("tab", { name: "Tournaments" }).click();
  await boss.locator("form", { hasText: "Director" }).getByLabel("Director").selectOption("director");
  await boss.locator("form", { hasText: "Director" }).getByRole("button", { name: "Create" }).click();
  await expect(boss.getByRole("link", { name: "Upcoming tournament #0" })).toBeVisible();
  await shot(boss, "admin");

  // Players register themselves.
  for (const p of [ann, bob, cat, dan]) {
    await p.goto("/t/0");
    await button(p, "Register").click();
    await text(p, "You are registered.");
  }
  if (!zk) {
    // The paymaster would make a zkSync player wait a minute before registering again.
    await button(ann, "Withdraw").click();
    await button(ann, "Register").click();
    await text(ann, "You are registered.");
  }

  // The director runs it.
  await dir.goto("/t/0/run");
  await confirm(dir, "Start the tournament");
  await text(dir, "4 still playing");
  await dir.locator(".picks").last().getByRole("button", { name: "dan" }).click();
  await confirm(dir, "Remove 1");
  await text(dir, "3 still playing");
  await shot(dir, "run");
  await confirm(dir, "Close late registration");
  await expect(button(dir, "Close late registration")).toHaveCount(0);

  // A mistake, undone.
  await bust(dir, "ann", "bob");
  await text(dir, "Everything is recorded.");
  await confirm(dir, "Undo the last elimination");
  await text(dir, "3 still playing");
  // It stays undone: the app must not send it again.
  await dir.waitForTimeout(6000);
  await text(dir, "3 still playing");

  // No connection: busts wait on the device, even through a reload.
  const recording = zk ? "http://127.0.0.1:8011/**" : "**/api/**";
  await dir.route(recording, (r) => r.abort());
  await bust(dir, "cat", "ann");
  await text(dir, "1 not recorded yet");
  await shot(dir, "offline");
  await dir.unroute(recording);
  await dir.reload();
  await text(dir, "Everything is recorded.");
  await text(dir, "2 still playing");

  // The bust is recorded but the reply is lost: it must not be recorded twice.
  let lost = 0;
  await dir.route(recording, async (r) => {
    const body = r.request().postData() ?? "";
    const isBust = zk ? body.includes("eth_sendRawTransaction") : r.request().url().endsWith("/eliminate");
    if (!isBust || lost) return r.continue();
    lost++;
    await r.fetch();
    await r.abort();
  });
  await bust(dir, "bob", "ann");
  await text(dir, "Everything is recorded.");
  expect(lost).toBe(1);
  await text(dir, "1 still playing");
  await confirm(dir, "Seal the result");
  await text(dir, "The result is sealed.");

  // Validated, checked and counted: 3 players, ann wins with 2 knockouts: 60 + 5 + 5 + 10.
  await boss.goto("/admin");
  await confirm(boss, "Validate and lock");
  await expect(button(boss, "Validate and lock")).toHaveCount(0);
  await ann.goto("/t/0");
  await text(ann, "You finished in place 1.");
  await button(ann, "Check against the record").click();
  await text(ann, "The standings match the recorded history.");
  await shot(ann, "result");
  await ann.getByRole("link", { name: "Ranking" }).click();
  await expect(ann.locator("tbody tr").first()).toContainText(/1\s*ann\s*80\s*1\s*1/);
  await shot(ann, "ranking");

  await ann.goto("/");
  await text(ann, "Latest tournaments");
  await shot(ann, "home");
  await ann.getByRole("link", { name: "ann" }).last().click();
  await button(ann, "Français").click();
  await ann.getByRole("link", { name: "Classement" }).click();
  await expect(ann.getByRole("heading", { level: 1 })).toHaveText("Classement, saison 1");
  if (process.env.SHOTS) {
    const fresh = await (await browser.newContext({ baseURL })).newPage();
    let bytes = 0;
    fresh.on("response", async (r) => (bytes += (await r.body().catch(() => Buffer.alloc(0))).length));
    await fresh.goto("/", { waitUntil: "networkidle" });
    await fresh.waitForTimeout(1500);
    await shot(fresh, "landing");
    console.log(info.project.name, "first visit downloads", Math.round(bytes / 1024), "KB uncompressed");
  }
});
