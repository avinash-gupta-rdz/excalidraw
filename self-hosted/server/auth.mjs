import {
  createHash,
  randomBytes,
  randomUUID,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";

import { transaction } from "./db.mjs";
import { HttpError } from "./http.mjs";

const DAY = 24 * 60 * 60 * 1000;
export const SESSION_AGE = 30 * DAY;
const LINK_AGE = 7 * DAY;

const SCRYPT = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const deriveKey = promisify(scrypt);

export const newToken = () => randomBytes(32).toString("base64url");

/** Only hashes of tokens are stored, so a leaked database signs nobody in. */
const hashToken = (token) =>
  createHash("sha256").update(String(token)).digest("hex");

export const hashPassword = async (password) => {
  const salt = randomBytes(16);
  const key = await deriveKey(password, salt, 32, SCRYPT);
  return `${salt.toString("base64")}:${key.toString("base64")}`;
};

export const verifyPassword = async (password, stored) => {
  const [salt, key] = stored.split(":").map((v) => Buffer.from(v, "base64"));
  return timingSafeEqual(await deriveKey(password, salt, 32, SCRYPT), key);
};

// checked for unknown usernames, so that they take as long as known ones
const decoyHash = hashPassword(newToken());

export const checkPassword = (password) => {
  if (typeof password !== "string" || password.length < 12) {
    throw new HttpError(400, "Use a password of at least 12 characters");
  }
  if (password.length > 200) {
    throw new HttpError(400, "That password is too long");
  }
  return password;
};

const checkUsername = (username) => {
  if (
    typeof username !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._@+-]{1,63}$/.test(username)
  ) {
    throw new HttpError(
      400,
      "Use 2 to 64 letters, digits or . _ @ + - for the username",
    );
  }
  return username;
};

/** Counts failures per key; a key over its limit is refused until it ages. */
export class FailureLimiter {
  constructor(windowMs = 15 * 60 * 1000) {
    this.windowMs = windowMs;
    this.failures = new Map();
  }
  check(limits) {
    const now = Date.now();
    for (const [key, limit] of limits) {
      const entry = this.failures.get(key);
      if (entry && entry.resetAt > now && entry.count >= limit) {
        throw new HttpError(429, "Too many attempts. Try again in 15 minutes");
      }
    }
  }
  /** Counted before the slow check, so parallel guesses can't slip through. */
  add(limits) {
    const now = Date.now();
    for (const [key] of limits) {
      const entry = this.failures.get(key);
      if (entry && entry.resetAt > now) {
        entry.count++;
      } else {
        this.failures.set(key, { count: 1, resetAt: now + this.windowMs });
      }
    }
  }
  forgive(limits) {
    for (const [key] of limits) {
      const entry = this.failures.get(key);
      if (entry && --entry.count <= 0) {
        this.failures.delete(key);
      }
    }
  }
  prune() {
    const now = Date.now();
    for (const [key, entry] of this.failures) {
      if (entry.resetAt <= now) {
        this.failures.delete(key);
      }
    }
  }
}

export const createAuth = (db) => {
  const limiter = new FailureLimiter();

  const startSession = (userId) => {
    const token = newToken();
    db.prepare(
      "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)",
    ).run(hashToken(token), userId, Date.now() + SESSION_AGE);
    return token;
  };

  const withLimits = async (limits, attempt) => {
    limiter.check(limits);
    limiter.add(limits);
    const result = await attempt();
    limiter.forgive(limits);
    return result;
  };

  return {
    hasUsers: () => !!db.prepare("SELECT 1 FROM users LIMIT 1").get(),

    getUser: (token) =>
      token
        ? db
            .prepare(
              `SELECT u.id, u.username, u.is_admin AS isAdmin
               FROM sessions s JOIN users u ON u.id = s.user_id
               WHERE s.token_hash = ? AND s.expires_at > ? AND NOT u.disabled`,
            )
            .get(hashToken(token), Date.now()) || null
        : null,

    signIn: (username, password, ip) => {
      if (typeof username !== "string" || typeof password !== "string") {
        throw new HttpError(400, "Enter a username and password");
      }
      const name = username.toLowerCase().slice(0, 64);
      return withLimits(
        [
          [`ip:${ip}`, 30],
          [`user:${name}:${ip}`, 10],
          [`user:${name}`, 100],
        ],
        async () => {
          const user = db
            .prepare("SELECT * FROM users WHERE username = ?")
            .get(name);
          const matches = await verifyPassword(
            password.slice(0, 200),
            user?.password_hash ?? (await decoyHash),
          );
          if (!user || !matches || user.disabled) {
            throw new HttpError(401, "Wrong username or password");
          }
          return startSession(user.id);
        },
      );
    },

    signOut: (token) => {
      db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(
        hashToken(token),
      );
    },

    /** Changes the user's own password, and signs out all their sessions. */
    changePassword: async (user, current, next, ip) => {
      checkPassword(next);
      const { password_hash } = db
        .prepare("SELECT password_hash FROM users WHERE id = ?")
        .get(user.id);
      await withLimits([[`change:${user.id}:${ip}`, 10]], async () => {
        if (
          !(await verifyPassword(String(current).slice(0, 200), password_hash))
        ) {
          throw new HttpError(400, "The current password is wrong");
        }
      });
      const hash = await hashPassword(next);
      return transaction(db, () => {
        db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(
          hash,
          user.id,
        );
        db.prepare("DELETE FROM sessions WHERE user_id = ?").run(user.id);
        return startSession(user.id);
      });
    },

    createLink: ({ userId = null, makesAdmin = false } = {}) => {
      const token = newToken();
      db.prepare(
        `INSERT INTO links (token_hash, user_id, makes_admin, expires_at)
         VALUES (?, ?, ?, ?)`,
      ).run(
        hashToken(token),
        userId,
        makesAdmin ? 1 : 0,
        Date.now() + LINK_AGE,
      );
      return `#${userId ? "reset" : "invite"}=${token}`;
    },

    /** Uses an invite or a password reset link, and signs its user in. */
    redeemLink: async (token, username, password, ip) => {
      const limits = [[`link:${ip}`, 30]];
      const find = () => {
        const link = db
          .prepare(
            "SELECT * FROM links WHERE token_hash = ? AND expires_at > ?",
          )
          .get(hashToken(token), Date.now());
        if (!link) {
          throw new HttpError(400, "This link has expired or was already used");
        }
        return link;
      };
      return withLimits(limits, async () => {
        if (!find().user_id) {
          checkUsername(username);
        }
        const hash = await hashPassword(checkPassword(password));
        return transaction(db, () => {
          // again: it may have been used while the password was hashed
          const link = find();
          let userId = link.user_id;
          if (userId) {
            db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(
              hash,
              userId,
            );
            db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
          } else {
            if (
              db.prepare("SELECT 1 FROM users WHERE username = ?").get(username)
            ) {
              throw new HttpError(409, "That username is taken");
            }
            userId = randomUUID();
            db.prepare(
              `INSERT INTO users (id, username, password_hash, is_admin, created_at)
               VALUES (?, ?, ?, ?, ?)`,
            ).run(userId, username, hash, link.makes_admin, Date.now());
          }
          db.prepare("DELETE FROM links WHERE token_hash = ?").run(
            link.token_hash,
          );
          return startSession(userId);
        });
      });
    },

    prune: () => {
      limiter.prune();
      db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(Date.now());
      db.prepare("DELETE FROM links WHERE expires_at <= ?").run(Date.now());
    },
  };
};
