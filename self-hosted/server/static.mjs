import { createHash } from "node:crypto";
import { createReadStream, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".webmanifest": "application/manifest+json",
  ".woff2": "font/woff2",
};

/**
 * Trims fonts for exports, with a library that makes functions from strings.
 * It runs in a worker, away from the page and its session: a worker follows
 * the policy it's served with, so only this one may do that.
 */
const EVAL_WORKER = /^\/assets\/subset-worker[^/]*\.js$/;
const EVAL_WORKER_POLICY =
  "default-src 'none'; script-src 'self' 'unsafe-eval'; connect-src 'self' data:";

/**
 * Serves the built app. Its files are listed once at start, and only listed
 * paths are served, so no request path ever reaches the file system.
 */
export const createStatic = (dir) => {
  const files = new Map();
  for (const entry of readdirSync(dir, {
    recursive: true,
    withFileTypes: true,
  })) {
    const type = TYPES[path.extname(entry.name)];
    if (entry.isFile() && type) {
      const file = path.join(entry.parentPath, entry.name);
      const { size, mtimeMs } = statSync(file);
      files.set(`/${path.relative(dir, file).split(path.sep).join("/")}`, {
        file,
        type,
        size,
        etag: `"${size.toString(36)}-${Math.floor(mtimeMs).toString(36)}"`,
      });
    }
  }
  const index = files.get("/index.html");
  if (!index) {
    throw new Error(`The app isn't built: there is no index.html in ${dir}`);
  }
  files.set("/", index);

  // the inline scripts of our own page are the only ones allowed to run
  const scriptHashes = [
    ...readFileSync(index.file, "utf8").matchAll(
      /<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g,
    ),
  ].map(
    ([, code]) =>
      `'sha256-${createHash("sha256").update(code).digest("base64")}'`,
  );

  return {
    scriptHashes,
    serve: (req, res, pathname) => {
      const entry = files.get(pathname);
      if (!entry) {
        return false;
      }
      const headers = {
        ETag: entry.etag,
        // names under /assets/ change with their content
        "Cache-Control": pathname.startsWith("/assets/")
          ? "public, max-age=31536000, immutable"
          : "no-cache",
        ...(EVAL_WORKER.test(pathname) && {
          "Content-Security-Policy": EVAL_WORKER_POLICY,
        }),
      };
      if (req.headers["if-none-match"] === entry.etag) {
        res.writeHead(304, headers).end();
        return true;
      }
      res.writeHead(200, {
        ...headers,
        "Content-Type": entry.type,
        "Content-Length": entry.size,
      });
      if (req.method === "HEAD") {
        res.end();
      } else {
        createReadStream(entry.file)
          .on("error", () => res.destroy())
          .pipe(res);
      }
      return true;
    },
  };
};
