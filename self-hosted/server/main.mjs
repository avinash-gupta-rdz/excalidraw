/**
 * Serves Excalidraw with accounts and saved designs.
 *
 *   node main.mjs                         run the server
 *   node main.mjs reset-link <username>   print a link to set a new password
 *   node main.mjs backup                  write today's backup now
 *
 * Needs nothing but Node.js: no packages are installed for it.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createApp } from "./app.mjs";
import { createAuth } from "./auth.mjs";
import { backUp, openDatabase } from "./db.mjs";
import { createStatic } from "./static.mjs";

process.umask(0o077);

const here = path.dirname(fileURLToPath(import.meta.url));
const {
  PORT = "3010",
  HOST = "127.0.0.1",
  PUBLIC_URL = `http://localhost:${PORT}`,
  DATA_DIR = path.join(here, "../data"),
  APP_DIR = path.join(here, "../../excalidraw-app/build"),
  TRUST_PROXY = "false",
  // only the API, for developing the app with Vite
  API_ONLY = "false",
} = process.env;

const publicUrl = new URL(PUBLIC_URL);
if (
  publicUrl.protocol !== "https:" &&
  !["localhost", "127.0.0.1"].includes(publicUrl.hostname)
) {
  console.error(
    `PUBLIC_URL is ${PUBLIC_URL}. It has to start with https://, or passwords would cross the internet unencrypted.`,
  );
  process.exit(1);
}

const db = openDatabase(DATA_DIR);
const [command, argument] = process.argv.slice(2);

if (command === "reset-link") {
  const user = db
    .prepare("SELECT id FROM users WHERE username = ?")
    .get(argument ?? "");
  if (!user) {
    console.error(`There is no user "${argument ?? ""}"`);
    process.exit(1);
  }
  console.log(
    `${publicUrl.origin}/${createAuth(db).createLink({ userId: user.id })}`,
  );
} else if (command === "backup") {
  console.log(backUp(db, DATA_DIR));
} else if (command) {
  console.error(`Unknown command "${command}"`);
  process.exit(1);
} else {
  const { server, auth } = createApp({
    db,
    statics: API_ONLY === "true" ? null : createStatic(APP_DIR),
    publicUrl: PUBLIC_URL,
    trustProxy: TRUST_PROXY === "true",
  });

  const maintain = () => {
    try {
      auth.prune();
      if (auth.hasUsers()) {
        backUp(db, DATA_DIR);
      }
    } catch (error) {
      console.error("Maintenance failed", error);
    }
  };
  maintain();
  setInterval(maintain, 60 * 60 * 1000).unref();

  server.listen(Number(PORT), HOST, () => {
    console.log(`Listening on ${HOST}:${PORT} for ${publicUrl.origin}`);
    if (!auth.hasUsers()) {
      // links from earlier starts
      db.exec("DELETE FROM links");
      console.log(
        `\nNo accounts yet. Create the administrator's here (works once):\n\n  ${
          publicUrl.origin
        }/${auth.createLink({ makesAdmin: true })}\n`,
      );
    }
  });

  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      server.close(() => {
        db.close();
        process.exit(0);
      });
      server.closeIdleConnections();
      setTimeout(() => process.exit(0), 5000).unref();
    });
  }
}
