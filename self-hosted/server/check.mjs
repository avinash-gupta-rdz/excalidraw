/** Checks the server through its HTTP API: `node --test self-hosted/server/check.mjs` */
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import { createApp } from "./app.mjs";
import { backUp, openDatabase } from "./db.mjs";
import { createStatic } from "./static.mjs";

const PASSWORD = "correct horse battery";
const ORIGIN = "https://draw.example.com";

let dir;
let db;
let app;
let base;

before(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "designs-"));
  mkdirSync(path.join(dir, "app/assets"), { recursive: true });
  writeFileSync(
    path.join(dir, "app/index.html"),
    `<script>window.a = 1</script><script type="module" src="/assets/a.js"></script>`,
  );
  writeFileSync(path.join(dir, "app/assets/a.js"), "1");
  writeFileSync(path.join(dir, "secret.txt"), "secret");
  db = openDatabase(path.join(dir, "data"));
  app = createApp({
    db,
    statics: createStatic(path.join(dir, "app")),
    publicUrl: ORIGIN,
    trustProxy: true,
  });
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${app.server.address().port}`;
});

after(() => {
  app.server.close();
  app.server.closeAllConnections();
  db.close();
  rmSync(dir, { recursive: true });
});

/** A browser: keeps its cookie, and sends our origin. */
const client = (ip = "10.0.0.1") => {
  let cookie = "";
  return async (method, url, data, headers = {}) => {
    const body = method === "GET" ? undefined : data;
    const response = await fetch(base + url, {
      method,
      headers: {
        Origin: ORIGIN,
        Cookie: cookie,
        "X-Forwarded-For": ip,
        ...(body && { "Content-Type": "application/json" }),
        ...headers,
      },
      body: body && JSON.stringify(body),
    });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) {
      cookie = setCookie.split(";")[0];
    }
    const text = await response.text();
    return {
      status: response.status,
      headers: response.headers,
      setCookie,
      body: /json/.test(response.headers.get("content-type") || "")
        ? JSON.parse(text)
        : text,
    };
  };
};

const tokenOf = (link) => link.split("=")[1];

const signUp = async (username, options) => {
  const call = client();
  const { status, body, setCookie } = await call("POST", "/api/redeem-link", {
    token: tokenOf(app.auth.createLink(options)),
    username,
    password: PASSWORD,
  });
  assert.equal(status, 200, JSON.stringify(body));
  return { call, user: body, setCookie };
};

const scene = (...ids) => ({
  elements: ids.map((id) => ({ id })),
  appState: {},
});

test("an invite makes one account, with a protected session cookie", async () => {
  const link = app.auth.createLink({ makesAdmin: true });
  const redeem = (username) =>
    client()("POST", "/api/redeem-link", {
      token: tokenOf(link),
      username,
      password: PASSWORD,
    });
  const [a, b] = await Promise.all([redeem("first"), redeem("second")]);
  assert.deepEqual([a.status, b.status].sort(), [200, 400]);
  const { setCookie } = a.status === 200 ? a : b;
  assert.match(setCookie, /^__Host-session=.*HttpOnly.*SameSite=Lax.*Secure/);

  const stored = JSON.stringify(db.prepare("SELECT * FROM sessions").all());
  assert.ok(!stored.includes(setCookie.split(/[=;]/)[1]));
});

test("weak passwords, taken usernames and made-up links are refused", async () => {
  await signUp("taken");
  const redeem = (body) => client()("POST", "/api/redeem-link", body);
  const token = tokenOf(app.auth.createLink());
  assert.equal(
    (await redeem({ token, username: "weak", password: "short" })).status,
    400,
  );
  assert.equal(
    (await redeem({ token, username: "TAKEN", password: PASSWORD })).status,
    409,
  );
  assert.equal(
    (await redeem({ token: "x", username: "new", password: PASSWORD })).status,
    400,
  );
});

test("signing in, out, and guessing passwords", async () => {
  await signUp("grace");
  const call = client("10.0.0.2");
  const signIn = (password, as = call) =>
    as("POST", "/api/sign-in", { username: "Grace", password });

  assert.equal((await signIn(PASSWORD)).status, 200);
  assert.equal((await call("GET", "/api/me")).body.username, "grace");
  await call("POST", "/api/sign-out");
  assert.equal((await call("GET", "/api/me")).status, 401);

  const guesses = await Promise.all(
    Array.from({ length: 12 }, () => signIn("wrong password!")),
  );
  assert.equal(guesses.filter(({ status }) => status === 401).length, 10);
  assert.equal(guesses.filter(({ status }) => status === 429).length, 2);
  // even the right one, from there; the owner elsewhere isn't locked out
  assert.equal((await signIn(PASSWORD)).status, 429);
  assert.equal((await signIn(PASSWORD, client("10.0.0.3"))).status, 200);
});

test("a password change signs out the other devices", async () => {
  const { call } = await signUp("linus");
  const other = client();
  await other("POST", "/api/sign-in", {
    username: "linus",
    password: PASSWORD,
  });
  const change = (current) =>
    call("POST", "/api/password", { current, next: "another long password" });
  assert.equal((await change("wrong password!")).status, 400);
  assert.equal((await change(PASSWORD)).status, 200);
  assert.equal((await other("GET", "/api/me")).status, 401);
  assert.equal((await call("GET", "/api/me")).status, 200);
});

test("requests from other websites are refused", async () => {
  const { call } = await signUp("csrf");
  for (const Origin of ["https://evil.example", "null"]) {
    const { status } = await call(
      "POST",
      "/api/designs",
      { name: "x" },
      { Origin },
    );
    assert.equal(status, 403);
  }
  assert.equal((await call("GET", "/api/designs")).body.designs.length, 0);
});

test("nobody reaches another user's designs, folders or images", async () => {
  const { call: owner } = await signUp("owner");
  const { call: other } = await signUp("other");
  const { body: folder } = await owner("POST", "/api/folders", { name: "F" });
  const { body: design } = await owner("POST", "/api/designs", { name: "D" });
  const url = `/api/designs/${design.id}`;
  const image = { dataURL: "data:image/png;base64,AA", mimeType: "image/png" };
  assert.equal((await owner("PUT", `${url}/files/img`, image)).status, 200);

  const save = { scene: scene(), baseVersion: 1, writer: "w", seq: 1 };
  for (const [method, path, body] of [
    ["GET", url],
    ["GET", `${url}/meta`],
    ["GET", `${url}/thumbnail`],
    ["GET", `${url}/files/img`],
    ["PUT", `${url}/files/img`, image],
    ["PUT", `${url}/scene`, save],
    ["PUT", `${url}/thumbnail`, { dataURL: null }],
    ["PATCH", url, { name: "mine" }],
    ["DELETE", url],
    ["POST", "/api/designs", { name: "copy", copyOf: design.id }],
    ["POST", "/api/designs", { name: "x", folderId: folder.id }],
    ["POST", "/api/folders", { name: "x", parentId: folder.id }],
    ["PATCH", `/api/folders/${folder.id}`, { name: "mine" }],
    ["DELETE", `/api/folders/${folder.id}`],
  ]) {
    assert.equal((await other(method, path, body)).status, 404, path);
    assert.equal((await client()(method, path, body)).status, 401, path);
  }
  for (const [method, path] of [
    ["GET", "/api/users"],
    ["POST", "/api/invites"],
    ["PATCH", "/api/users/x"],
    ["POST", "/api/users/x/reset-link"],
  ]) {
    assert.equal((await other(method, path, {})).status, 403, path);
  }
});

test("a save never overwrites one it didn't know of", async () => {
  const { call } = await signUp("saver");
  const { body: design } = await call("POST", "/api/designs", { name: "D" });
  const url = `/api/designs/${design.id}`;
  const save = (writer, seq, baseVersion, id) =>
    call("PUT", `${url}/scene`, { scene: scene(id), baseVersion, writer, seq });

  assert.equal((await save("laptop", 1, 1, "a")).body.version, 2);
  const conflict = await save("phone", 1, 1, "b");
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.version, 2);
  // the laptop didn't hear that its save got through
  assert.equal((await save("laptop", 2, 1, "c")).body.version, 3);
  // and an older one of its saves arrives late
  assert.equal((await save("laptop", 1, 1, "a")).status, 409);
  // two at once from the same version: one wins
  const both = await Promise.all([
    save("tab1", 1, 3, "d"),
    save("tab2", 1, 3, "e"),
  ]);
  assert.deepEqual(both.map(({ status }) => status).sort(), [200, 409]);
});

test("a copy keeps its images when the original is deleted", async () => {
  const { call } = await signUp("copier");
  const { body: design } = await call("POST", "/api/designs", { name: "D" });
  const url = `/api/designs/${design.id}`;
  const image = { dataURL: "data:image/png;base64,AA", mimeType: "image/png" };
  await call("PUT", `${url}/files/img`, image);
  await call("PUT", `${url}/scene`, {
    scene: scene("a"),
    baseVersion: 1,
    writer: "w",
    seq: 1,
  });
  const { body: copy } = await call("POST", "/api/designs", {
    name: "Copy",
    copyOf: design.id,
  });
  assert.equal((await call("DELETE", url)).status, 400, "not in the trash");
  await call("PATCH", url, { trashed: true });
  assert.equal((await call("DELETE", url)).status, 200);
  assert.equal((await call("GET", url)).status, 404);
  const { body } = await call("GET", `/api/designs/${copy.id}`);
  assert.deepEqual(body.scene, scene("a"));
  assert.equal(
    (await call("GET", `/api/designs/${copy.id}/files/img`)).body.dataURL,
    image.dataURL,
  );
});

test("folders nest, can't contain themselves, and never take designs along", async () => {
  const { call } = await signUp("folders");
  const folder = async (name, parentId) =>
    (await call("POST", "/api/folders", { name, parentId })).body.id;
  const top = await folder("Top");
  const middle = await folder("Middle", top);
  const bottom = await folder("Bottom", middle);
  const { body: design } = await call("POST", "/api/designs", {
    name: "D",
    folderId: middle,
  });
  for (const parentId of [top, bottom]) {
    const { status } = await call("PATCH", `/api/folders/${top}`, { parentId });
    assert.equal(status, 400);
  }
  assert.equal((await call("DELETE", `/api/folders/${middle}`)).status, 200);
  const { body } = await call("GET", "/api/designs");
  assert.equal(body.designs.find(({ id }) => id === design.id).folderId, top);
  assert.equal(body.folders.find(({ id }) => id === bottom).parentId, top);
});

test("a view link shows one design until it's turned off", async () => {
  const { call } = await signUp("sharer");
  const { body: design } = await call("POST", "/api/designs", { name: "D" });
  const url = `/api/designs/${design.id}`;
  const share = async (shared) =>
    (await call("PATCH", url, { shared })).body.shareToken;
  const token = await share(true);
  const visitor = client();
  const visit = async () =>
    (await visitor("GET", `/api/shared/${token}`)).status;

  const { body } = await visitor("GET", `/api/shared/${token}`);
  assert.deepEqual(Object.keys(body).sort(), ["name", "scene"]);
  assert.equal((await visitor("GET", "/api/shared/null")).status, 404);
  await call("PATCH", url, { trashed: true });
  assert.equal(await visit(), 404);
  await call("PATCH", url, { trashed: false });
  assert.equal(await visit(), 200);
  await share(false);
  assert.equal(await visit(), 404);
  assert.notEqual(await share(true), token);
});

test("an administrator invites, resets passwords and disables accounts", async () => {
  const { call: admin, user: self } = await signUp("boss", {
    makesAdmin: true,
  });
  const { call: member, user } = await signUp("member");
  assert.match(
    (await admin("POST", "/api/invites")).body.url,
    /^https:\/\/draw\.example\.com\/#invite=/,
  );
  const { body } = await admin("POST", `/api/users/${user.id}/reset-link`);
  const fresh = client();
  await fresh("POST", "/api/redeem-link", {
    token: tokenOf(body.url),
    password: "a brand new password",
  });
  assert.equal((await fresh("GET", "/api/me")).body.username, "member");
  assert.equal((await member("GET", "/api/me")).status, 401);

  const disable = (id) =>
    admin("PATCH", `/api/users/${id}`, { disabled: true });
  assert.equal((await disable(self.id)).status, 400);
  assert.equal((await disable(user.id)).status, 200);
  assert.equal((await fresh("GET", "/api/me")).status, 401);
  const again = await client()("POST", "/api/sign-in", {
    username: "member",
    password: "a brand new password",
  });
  assert.equal(again.status, 401);
});

test("oversized and malformed requests are refused", async () => {
  const big = { username: "a", password: "x".repeat(20_000) };
  assert.equal((await client()("POST", "/api/sign-in", big)).status, 413);
  const plain = await client()(
    "POST",
    "/api/sign-in",
    { a: 1 },
    {
      "Content-Type": "text/plain",
    },
  );
  assert.equal(plain.status, 415);
});

test("only the app's files are served, with its scripts allowed", async () => {
  const page = await client()("GET", "/?drawing=1");
  assert.equal(page.status, 200);
  const policy = page.headers.get("content-security-policy");
  assert.match(policy, /script-src 'self' 'wasm-unsafe-eval' 'sha256-[^ ]+';/);
  assert.match(page.headers.get("strict-transport-security"), /max-age/);
  assert.match(
    (await client()("GET", "/assets/a.js")).headers.get("cache-control"),
    /immutable/,
  );

  // `fetch` would tidy these up
  for (const target of [
    "/../secret.txt",
    "/%2e%2e/secret.txt",
    "/assets/..%2f..%2f../secret.txt",
  ]) {
    const status = await new Promise((resolve, reject) => {
      request(base, { path: target }, (res) => {
        res.resume();
        resolve(res.statusCode);
      })
        .on("error", reject)
        .end();
    });
    assert.equal(status, 404, target);
  }
});

test("a backup opens as a complete database, and old ones go", () => {
  const data = path.join(dir, "backup-check");
  const source = openDatabase(data);
  for (let day = 1; day <= 9; day++) {
    backUp(source, data, new Date(Date.UTC(2026, 0, day)));
  }
  source.close();
  assert.equal(readdirSync(path.join(data, "backups")).length, 7);

  const target = backUp(db, path.join(dir, "data"));
  const restored = path.join(dir, "restored");
  mkdirSync(restored);
  db.prepare("VACUUM INTO ?").run(path.join(restored, "designs.db"));
  const copy = openDatabase(restored);
  assert.ok(target.endsWith(".db"));
  assert.equal(
    copy.prepare("SELECT count(*) AS n FROM users").get().n,
    db.prepare("SELECT count(*) AS n FROM users").get().n,
  );
  copy.close();
});
