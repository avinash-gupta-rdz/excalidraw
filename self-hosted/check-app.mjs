/**
 * Checks the built app in a real browser, against a server with a database of
 * its own: `node self-hosted/check-app.mjs [folder for screenshots]`
 *
 * Needs the build (see README.md) and `playwright install chromium`, or a
 * Chromium at CHROMIUM_PATH.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";

const PORT = 3917;
const URL_BASE = `http://localhost:${PORT}`;
const PASSWORD = "correct horse battery";
const here = path.dirname(fileURLToPath(import.meta.url));
const screenshots = process.argv[2];

const dataDir = mkdtempSync(path.join(tmpdir(), "designs-app-"));
const server = spawn(
  process.execPath,
  ["--no-warnings", path.join(here, "server/main.mjs")],
  {
    env: {
      ...process.env,
      PORT: String(PORT),
      DATA_DIR: dataDir,
      PUBLIC_URL: URL_BASE,
    },
    stdio: ["ignore", "pipe", "inherit"],
  },
);
process.on("exit", () => {
  server.kill();
  rmSync(dataDir, { recursive: true, force: true });
});
setTimeout(() => {
  console.error("Timed out");
  process.exit(1);
}, 90_000).unref();

const inviteLink = await new Promise((resolve, reject) => {
  let output = "";
  server.stdout.on("data", (data) => {
    output += data;
    const match = /http\S+#invite=\S+/.exec(output);
    if (match) {
      resolve(match[0]);
    }
  });
  server.on("exit", (code) => reject(new Error(`The server exited: ${code}`)));
});

const browser = await chromium.launch({
  // another Chromium than the one Playwright installs
  executablePath: process.env.CHROMIUM_PATH,
});
const problems = [];

const newContext = async (options) => {
  const context = await browser.newContext(options);
  context.setDefaultTimeout(4000);
  // export with a download, rather than the system's file dialog
  await context.addInitScript(() => {
    delete window.showOpenFilePicker;
    delete window.showSaveFilePicker;
  });
  context.on("console", (message) => {
    if (message.type() === "error") {
      problems.push(`${message.text()} ${message.location().url}`);
    }
  });
  context.on("weberror", (error) => problems.push(String(error.error())));
  return context;
};

const step = async (name, run) => {
  const start = Date.now();
  await run();
  console.log(`ok - ${name} (${Date.now() - start} ms)`);
};

const shoot = (page, name) =>
  screenshots &&
  page.screenshot({ path: path.join(screenshots, `${name}.png`) });

const signIn = async (page) => {
  await page.getByLabel("Username").fill("avery");
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
};

const draw = async (page, x, y) => {
  await page.keyboard.press("Escape");
  await page.keyboard.press("r");
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 60, y + 40, { steps: 4 });
  await page.mouse.up();
};

const status = (page) => page.locator(".sh-status");
const isStatus = (page, value) =>
  page.locator(`.sh-status[data-status="${value}"]`).waitFor();
const canvasReady = (page) => page.locator("canvas.interactive").waitFor();

/** What the server has, asked from the page with its session. */
const stored = (page, id) =>
  page.evaluate(async (id) => (await fetch(`/api/designs/${id}`)).json(), id);
const idOf = (page) => new URL(page.url()).searchParams.get("drawing");

const saved = async (page, count) => {
  const deadline = Date.now() + 8000;
  for (;;) {
    // (none while signed out)
    const { scene } = await stored(page, idOf(page));
    if (scene?.elements.length === count) {
      await isStatus(page, "saved");
      return;
    }
    assert.ok(
      Date.now() < deadline,
      `expected ${count} saved elements, got ${
        scene?.elements.length
      } (${await status(page).textContent()})`,
    );
    await page.waitForTimeout(100);
  }
};

try {
  const laptop = await newContext({ viewport: { width: 1280, height: 800 } });
  const page = await laptop.newPage();
  let firstId;

  await step("the first account is made from the link in the log", async () => {
    await page.goto(inviteLink);
    await page.getByLabel("Username").fill("avery");
    await page.getByLabel("New password").fill(PASSWORD);
    await page.getByLabel("The same password").fill(PASSWORD);
    await page.getByRole("button", { name: "Create account" }).click();
    await page.getByRole("heading", { name: "My designs" }).waitFor();
  });

  await step("a design is made in a folder, drawn on, and saved", async () => {
    await page.getByRole("button", { name: "New folder" }).click();
    await page.getByRole("textbox", { name: "Name", exact: true }).fill("Work");
    await page.getByRole("button", { name: "Create" }).click();
    await page.getByRole("button", { name: "Work", exact: true }).click();
    await page.getByRole("button", { name: "New design" }).click();
    await canvasReady(page);
    await shoot(page, "welcome");
    await draw(page, 400, 300);
    await draw(page, 600, 300);
    await saved(page, 2);
    firstId = idOf(page);
  });

  await step("an image is stored, and survives a reload", async () => {
    await page.evaluate(async () => {
      const canvas = new OffscreenCanvas(80, 60);
      const context = canvas.getContext("2d");
      context.fillStyle = "tomato";
      context.fillRect(0, 0, 80, 60);
      const data = new DataTransfer();
      const blob = await canvas.convertToBlob();
      data.items.add(new File([blob], "a.png", { type: "image/png" }));
      document.querySelector("canvas.interactive").dispatchEvent(
        new DragEvent("drop", {
          dataTransfer: data,
          clientX: 500,
          clientY: 500,
          bubbles: true,
        }),
      );
    });
    await saved(page, 3);
    const { scene } = await stored(page, firstId);
    const image = scene.elements.find(({ type }) => type === "image");
    assert.equal(image.status, "saved");
    const loaded = page.waitForResponse((response) =>
      response.url().includes(`/files/${image.fileId}`),
    );
    await page.reload();
    assert.equal((await loaded).status(), 200);
    await canvasReady(page);
    const { version } = await stored(page, firstId);
    await page.waitForTimeout(1500);
    assert.equal(
      (await stored(page, firstId)).version,
      version,
      "opening a design doesn't change it",
    );
    await shoot(page, "editor");
  });

  await step(
    "exports to PNG and SVG work under the security policy",
    async () => {
      await page.keyboard.press("Escape");
      await page.keyboard.press("t");
      await page.mouse.click(700, 500);
      await page.keyboard.type("Hello");
      await page.keyboard.press("Escape");
      await saved(page, 4);
      await page.keyboard.press("ControlOrMeta+Shift+e");
      for (const type of ["PNG", "SVG"]) {
        await page.getByRole("dialog").getByText(type, { exact: true }).click();
        const [download] = await Promise.all([
          page.waitForEvent("download"),
          page.getByRole("button", { name: `Export to ${type}` }).click(),
        ]);
        const { size } = statSync(await download.path());
        assert.ok(size > 500, `${type} of ${size} bytes`);
      }
      await page.getByRole("button", { name: "Close" }).click();
    },
  );

  await step(
    "the list shows the folder, the thumbnail and other actions",
    async () => {
      await page.getByRole("button", { name: "My designs" }).first().click();
      await page.getByRole("heading", { name: "My designs" }).waitFor();
      assert.match(page.url(), /folder=/);
      const image = page.locator(".sh-thumbnail img");
      await image.waitFor();
      assert.ok(
        await image.evaluate((img) =>
          img.decode().then(() => img.naturalWidth > 100),
        ),
      );

      const act = async (name, action) => {
        await page.getByRole("button", { name: `Actions for ${name}` }).click();
        await page.getByRole("menuitem", { name: action, exact: true }).click();
      };
      await act("Untitled design", "Rename");
      await page
        .getByRole("textbox", { name: "Name", exact: true })
        .fill("Plan");
      await page.getByRole("button", { name: "Rename", exact: true }).click();
      await act("Plan", "Duplicate");
      await page.getByText("Plan (copy)").waitFor();
      await act("Plan (copy)", "Move");
      await page.getByRole("combobox").selectOption("");
      await page.getByRole("button", { name: "Move", exact: true }).click();
      await page.getByRole("dialog").waitFor({ state: "detached" });
      await page
        .getByRole("button", { name: "My designs", exact: true })
        .click();
      await page.getByRole("link", { name: "Plan (copy)" }).waitFor();
      await shoot(page, "home");
      // drag it back into the folder
      await page
        .getByRole("listitem")
        .filter({ hasText: "Plan (copy)" })
        .dragTo(page.getByRole("button", { name: "Work", exact: true }));
      await page
        .getByRole("link", { name: "Plan (copy)" })
        .waitFor({ state: "detached" });
      await page.getByLabel("Search designs").fill("copy");
      await page.getByText("Work ·").waitFor();
      await act("Plan (copy)", "Move to trash");
      await page.getByText("No design has that name").waitFor();
      await page.getByRole("button", { name: "Trash", exact: true }).click();
      await act("Plan (copy)", "Restore");
      await page.getByText("The trash is empty").waitFor();
    },
  );

  await step("two designs open in two tabs stay apart", async () => {
    const { designs } = await page.evaluate(async () =>
      (await fetch("/api/designs")).json(),
    );
    const secondId = designs.find(({ name }) => name === "Plan (copy)").id;
    const other = await laptop.newPage();
    await page.goto(`${URL_BASE}/?drawing=${firstId}`);
    await other.goto(`${URL_BASE}/?drawing=${secondId}`);
    await Promise.all([canvasReady(page), canvasReady(other)]);
    await page.bringToFront();
    await draw(page, 300, 200);
    await saved(page, 5);
    await other.bringToFront();
    await draw(other, 300, 200);
    await draw(other, 300, 300);
    await saved(other, 6);
    await page.bringToFront();
    await page.waitForTimeout(500);
    assert.equal((await stored(page, firstId)).scene.elements.length, 5);
    await other.close();
  });

  const phone = await newContext({
    viewport: { width: 390, height: 780 },
    hasTouch: true,
  });
  const mobile = await phone.newPage();

  await step(
    "another device shows the changes when it's back in use",
    async () => {
      await mobile.goto(`${URL_BASE}/?drawing=${firstId}`);
      await signIn(mobile);
      await canvasReady(mobile);
      await shoot(mobile, "phone");
      await draw(page, 300, 600);
      await saved(page, 6);
      await mobile.evaluate(() => window.dispatchEvent(new Event("focus")));
      await mobile.waitForTimeout(700);
      await draw(mobile, 100, 300);
      await saved(mobile, 7);
    },
  );

  await step("changes made on two devices at once are both kept", async () => {
    // `page` doesn't know of the last change
    await draw(page, 900, 300);
    await isStatus(page, "conflict");
    await shoot(page, "conflict");
    await page.getByRole("button", { name: "Keep mine as a copy" }).click();
    await page.waitForURL((url) => url.searchParams.get("drawing") !== firstId);
    await canvasReady(page);
    assert.equal((await stored(page, idOf(page))).scene.elements.length, 7);
    assert.equal((await stored(page, idOf(page))).name, "Plan (my copy)");
    assert.equal((await stored(page, firstId)).scene.elements.length, 7);
  });

  await step("drawing goes on offline, also through a crash", async () => {
    const id = idOf(page);
    await laptop.setOffline(true);
    await draw(page, 900, 500);
    await isStatus(page, "retrying");
    await laptop.setOffline(false);
    await saved(page, 8);

    await laptop.setOffline(true);
    await draw(page, 900, 600);
    await isStatus(page, "retrying");
    await page.close({ runBeforeUnload: false });
    await laptop.setOffline(false);
    const again = await laptop.newPage();
    await again.goto(`${URL_BASE}/?drawing=${id}`);
    await canvasReady(again);
    await draw(again, 900, 200);
    await saved(again, 10);
    await again.close();
  });

  await step(
    "an ended session asks to sign in, and loses nothing",
    async () => {
      await phone.clearCookies();
      await draw(mobile, 200, 400);
      await mobile.getByText("You've been signed out").waitFor();
      await signIn(mobile);
      await saved(mobile, 8);
    },
  );

  await step("a view link works without an account, read-only", async () => {
    const token = await mobile.evaluate(async (id) => {
      const response = await fetch(`/api/designs/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shared: true }),
      });
      return (await response.json()).shareToken;
    }, firstId);
    const visitor = await newContext({
      viewport: { width: 1000, height: 700 },
    });
    const view = await visitor.newPage();
    const image = view.waitForResponse((response) =>
      response.url().includes("/files/"),
    );
    await view.goto(`${URL_BASE}/#view=${token}`);
    await canvasReady(view);
    assert.equal((await image).status(), 200);
    await view.waitForTimeout(500);
    assert.equal(await view.locator(".sh-status").count(), 0);
    assert.equal(await view.getByTestId("toolbar-rectangle").count(), 0);
    await shoot(view, "shared");
    await view.goto(URL_BASE);
    await view.getByRole("heading", { name: "Sign in" }).waitFor();
  });

  // of the steps offline and signed out, and the first visit
  const expected = /ERR_INTERNET_DISCONNECTED|status of 401|status of 409/;
  const unexpected = [...new Set(problems)].filter(
    (problem) => !expected.test(problem),
  );
  console.log(
    unexpected.length
      ? `errors in the console:\n${unexpected.join("\n")}`
      : "ok - no unexpected errors in the console",
  );
  process.exitCode = unexpected.length ? 1 : 0;
} catch (error) {
  console.error(error);
  console.error("console errors:", [...new Set(problems)]);
  for (const context of browser.contexts()) {
    for (const [index, page] of context.pages().entries()) {
      await shoot(
        page,
        `failure-${browser.contexts().indexOf(context)}-${index}`,
      );
    }
  }
  process.exitCode = 1;
} finally {
  await browser.close();
  process.exit();
}
