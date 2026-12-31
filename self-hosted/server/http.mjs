export class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export const readJson = async (req, maxBytes) => {
  if (!/^application\/json\b/.test(req.headers["content-type"] || "")) {
    throw new HttpError(415, "Expected JSON");
  }
  const tooLarge = () =>
    new HttpError(413, `Too large (over ${Math.floor(maxBytes / 1e6)} MB)`);
  if (Number(req.headers["content-length"]) > maxBytes) {
    throw tooLarge();
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) {
      throw tooLarge();
    }
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (body && typeof body === "object" && !Array.isArray(body)) {
      return body;
    }
  } catch {
    // answered below
  }
  throw new HttpError(400, "Invalid JSON");
};

export const sendJson = (res, status, body) => {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
};

export const readCookie = (req, name) => {
  for (const part of (req.headers.cookie || "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) {
      return value.join("=");
    }
  }
  return null;
};
