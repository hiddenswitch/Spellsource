import { expect, test } from "@playwright/test";

test("the game feed reflects the latest release and inline code published on the website", async ({ page, request }, info) => {
  await page.goto("/whats-new", { waitUntil: "domcontentloaded" });
  const notes = page.locator(".markdown");
  const title = await notes.locator("h3").first().innerText();
  const code = notes.locator("li code").first();
  await expect(code).toBeVisible();
  await expect(code).toHaveCSS("color", "rgb(255, 241, 185)");
  await expect(code).toHaveCSS("background-color", "rgb(49, 45, 104)");
  await code.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("whats-new.png") });

  const response = await request.get("/api/whats-new?limit=4000", { headers: { Origin: "https://game.example" } });
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toMatch(/^text\/plain; charset=utf-8/i);
  expect(response.headers()["access-control-allow-origin"]).toBe("*");
  expect(response.headers()["cache-control"]).toContain("no-store");
  const body = await response.text();
  expect(body.length).toBeLessThanOrEqual(4000);
  expect(body).toContain(title);
  expect(body).toContain(`<noparse>${await code.innerText()}</noparse>`);
  for (const name of ["b", "i", "size", "color", "link", "u", "noparse"]) {
    expect(body.match(new RegExp("<" + name + "[=>]", "g"))?.length ?? 0).toBe(body.split("</" + name + ">").length - 1);
  }
  const short = await (await request.get("/api/whats-new?limit=800")).text();
  expect(short.length).toBeLessThanOrEqual(800);
  expect(body.startsWith(short)).toBe(true);
});
