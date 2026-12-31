import { createServer } from "node:http";

import { createAuth, SESSION_AGE } from "./auth.mjs";
import { createDesigns } from "./designs.mjs";
import { HttpError, readCookie, readJson, sendJson } from "./http.mjs";

const SMALL_BODY = 16 * 1024;
const SCENE_BODY = 25 * 1000 * 1000;
// the editor takes images of up to 4 MiB, which base64 makes a third larger
const FILE_BODY = 8 * 1000 * 1000;
const THUMBNAIL_BODY = 1000 * 1000;

/**
 * @param publicUrl the address people open, e.g. https://draw.example.com
 * @param trustProxy take the client's address from the reverse proxy
 */
export const createApp = ({ db, statics, publicUrl, trustProxy }) => {
  const { origin, protocol } = new URL(publicUrl);
  const isSecure = protocol === "https:";
  // browsers only take a `__Host-` cookie over HTTPS and for this exact host
  const cookieName = isSecure ? "__Host-session" : "session";

  const auth = createAuth(db);
  const designs = createDesigns(db);

  const securityHeaders = {
    "Content-Security-Policy": [
      "default-src 'self'",
      `script-src 'self' 'wasm-unsafe-eval' ${
        statics?.scriptHashes.join(" ") ?? ""
      }`,
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      // the editor names esm.sh as a fallback for each of our own fonts
      "font-src 'self' data: https://fonts.gstatic.com https://esm.sh",
      "img-src 'self' data: blob:",
      "connect-src 'self' data: blob: https://libraries.excalidraw.com https://raw.githubusercontent.com https://fonts.googleapis.com https://fonts.gstatic.com",
      "worker-src 'self' blob:",
      // websites embedded in a drawing
      "frame-src https:",
      "frame-ancestors 'none'",
      "form-action 'self'",
      "base-uri 'none'",
      "object-src 'none'",
    ].join("; "),
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "X-Robots-Tag": "noindex, nofollow",
    ...(isSecure && { "Strict-Transport-Security": "max-age=31536000" }),
  };

  const setSession = (res, token) => {
    res.setHeader(
      "Set-Cookie",
      `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${
        token ? SESSION_AGE / 1000 : 0
      }${isSecure ? "; Secure" : ""}`,
    );
  };

  const describe = (user) => ({
    username: user.username,
    isAdmin: !!user.isAdmin,
    id: user.id,
  });

  const requireAdmin = (user) => {
    if (!user.isAdmin) {
      throw new HttpError(403, "Only an administrator can do that");
    }
  };

  // each handler gets { req, res, user, token, ip, params }, and returns what
  // to answer with
  const publicRoutes = {
    "POST /api/sign-in": async ({ req, res, ip }) => {
      const { username, password } = await readJson(req, SMALL_BODY);
      const token = await auth.signIn(username, password, ip);
      setSession(res, token);
      return describe(auth.getUser(token));
    },
    "POST /api/redeem-link": async ({ req, res, ip }) => {
      const body = await readJson(req, SMALL_BODY);
      const token = await auth.redeemLink(
        body.token,
        body.username,
        body.password,
        ip,
      );
      setSession(res, token);
      return describe(auth.getUser(token));
    },
    "GET /api/health": () => {
      db.prepare("SELECT 1").get();
      return { ok: true };
    },
    "GET /api/shared/:token": ({ params }) => designs.getShared(params.token),
    "GET /api/shared/:token/files/:fileId": ({ params }) =>
      designs.getSharedFile(params.token, params.fileId),
  };

  const userRoutes = {
    "GET /api/me": ({ user }) => describe(user),
    "POST /api/sign-out": ({ res, token }) => {
      auth.signOut(token);
      setSession(res, "");
    },
    "POST /api/password": async ({ req, res, user, ip }) => {
      const { current, next } = await readJson(req, SMALL_BODY);
      setSession(res, await auth.changePassword(user, current, next, ip));
    },

    "GET /api/designs": ({ user }) => designs.list(user.id),
    "POST /api/designs": async ({ req, user }) =>
      designs.create(user.id, await readJson(req, SMALL_BODY)),
    "GET /api/designs/:id": ({ user, params }) =>
      designs.get(user.id, params.id),
    "GET /api/designs/:id/meta": ({ user, params }) =>
      designs.getMeta(user.id, params.id),
    "PATCH /api/designs/:id": async ({ req, user, params }) =>
      designs.update(user.id, params.id, await readJson(req, SMALL_BODY)),
    "DELETE /api/designs/:id": ({ user, params }) =>
      designs.remove(user.id, params.id),
    "PUT /api/designs/:id/scene": async ({ req, user, params }) =>
      designs.saveScene(user.id, params.id, await readJson(req, SCENE_BODY)),
    "GET /api/designs/:id/files/:fileId": ({ user, params }) =>
      designs.getFile(user.id, params.id, params.fileId),
    "PUT /api/designs/:id/files/:fileId": async ({ req, user, params }) =>
      designs.saveFile(
        user.id,
        params.id,
        params.fileId,
        await readJson(req, FILE_BODY),
      ),
    "PUT /api/designs/:id/thumbnail": async ({ req, user, params }) =>
      designs.setThumbnail(
        user.id,
        params.id,
        await readJson(req, THUMBNAIL_BODY),
      ),
    "GET /api/designs/:id/thumbnail": ({ res, user, params }) => {
      const thumbnail = designs.getThumbnail(user.id, params.id);
      res.writeHead(200, {
        "Content-Type": "image/png",
        "Cache-Control": "no-store",
      });
      res.end(thumbnail);
    },

    "POST /api/folders": async ({ req, user }) =>
      designs.createFolder(user.id, await readJson(req, SMALL_BODY)),
    "PATCH /api/folders/:id": async ({ req, user, params }) =>
      designs.updateFolder(user.id, params.id, await readJson(req, SMALL_BODY)),
    "DELETE /api/folders/:id": ({ user, params }) =>
      designs.removeFolder(user.id, params.id),

    "GET /api/users": ({ user }) => {
      requireAdmin(user);
      return db
        .prepare(
          `SELECT id, username, is_admin AS isAdmin, disabled FROM users
           ORDER BY created_at`,
        )
        .all()
        .map((other) => ({
          ...other,
          isAdmin: !!other.isAdmin,
          disabled: !!other.disabled,
        }));
    },
    "POST /api/invites": ({ user }) => {
      requireAdmin(user);
      return { url: `${origin}/${auth.createLink()}` };
    },
    "POST /api/users/:id/reset-link": ({ user, params }) => {
      requireAdmin(user);
      if (!db.prepare("SELECT 1 FROM users WHERE id = ?").get(params.id)) {
        throw new HttpError(404, "User not found");
      }
      return { url: `${origin}/${auth.createLink({ userId: params.id })}` };
    },
    "PATCH /api/users/:id": async ({ req, user, params }) => {
      requireAdmin(user);
      const { disabled } = await readJson(req, SMALL_BODY);
      if (params.id === user.id) {
        throw new HttpError(400, "You can't disable your own account");
      }
      db.prepare("UPDATE users SET disabled = ? WHERE id = ?").run(
        disabled ? 1 : 0,
        params.id,
      );
      if (disabled) {
        db.prepare("DELETE FROM sessions WHERE user_id = ?").run(params.id);
      }
    },
  };

  const compile = (routes) =>
    Object.entries(routes).map(([route, handler]) => {
      const [method, pattern] = route.split(" ");
      return {
        method,
        handler,
        regex: new RegExp(
          `^${pattern.replace(/:(\w+)/g, "(?<$1>[A-Za-z0-9_-]+)")}$`,
        ),
      };
    });
  const compiled = [
    ...compile(publicRoutes).map((route) => ({ ...route, isPublic: true })),
    ...compile(userRoutes),
  ];

  const handleApi = async (req, res, pathname) => {
    // Another website can make a browser send requests with its cookies, but
    // not with our origin.
    if (req.method !== "GET" && req.headers.origin !== origin) {
      throw new HttpError(403, "Request from another website refused");
    }
    for (const { method, regex, handler, isPublic } of compiled) {
      const match = method === req.method && regex.exec(pathname);
      if (match) {
        const token = readCookie(req, cookieName);
        const user = isPublic ? null : auth.getUser(token);
        if (!isPublic && !user) {
          throw new HttpError(401, "Sign in first");
        }
        const forwarded =
          trustProxy && req.headers["x-forwarded-for"]?.split(",").pop().trim();
        const result = await handler({
          req,
          res,
          user,
          token,
          ip: forwarded || req.socket.remoteAddress,
          params: match.groups || {},
        });
        if (!res.writableEnded) {
          sendJson(res, 200, result ?? {});
        }
        return;
      }
    }
    throw new HttpError(404, "Not found");
  };

  const server = createServer(async (req, res) => {
    for (const [name, value] of Object.entries(securityHeaders)) {
      res.setHeader(name, value);
    }
    try {
      const { pathname } = new URL(req.url, "http://server");
      if (pathname.startsWith("/api/")) {
        await handleApi(req, res, pathname);
      } else if (
        !(req.method === "GET" || req.method === "HEAD") ||
        !statics?.serve(req, res, pathname)
      ) {
        throw new HttpError(404, "Not found");
      }
    } catch (error) {
      const isExpected = error instanceof HttpError;
      if (!isExpected && !req.destroyed) {
        console.error(req.method, error);
      }
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (!req.complete) {
        // don't read the rest of a refused upload
        res.setHeader("Connection", "close");
      }
      sendJson(res, isExpected ? error.status : 500, {
        error: isExpected ? error.message : "Something went wrong",
        ...error.details,
      });
    }
  });

  return { server, auth };
};
