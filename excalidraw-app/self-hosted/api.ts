import type { ExcalidrawElement, FileId } from "@excalidraw/element/types";
import type { AppState, BinaryFileData } from "@excalidraw/excalidraw/types";

const TIMEOUT_MS = 60_000;

export type User = { id: string; username: string; isAdmin: boolean };

export type OtherUser = User & { disabled: boolean };

export type Folder = { id: string; name: string; parentId: string | null };

export type DesignMeta = {
  id: string;
  name: string;
  folderId: string | null;
  version: number;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  shareToken: string | null;
  hasThumbnail: number;
};

export type Scene = {
  elements: readonly ExcalidrawElement[];
  appState: Partial<AppState>;
};

export type Design = DesignMeta & { scene: Scene };

export class ApiError extends Error {
  /** the HTTP status; 0 if the server wasn't reached */
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** `body` may be JSON text already */
const call = async <T>(
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  body?: object | string,
): Promise<T> => {
  let response: Response;
  let text: string;
  try {
    response = await fetch(`/api/${path}`, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: typeof body === "object" ? JSON.stringify(body) : body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    text = await response.text();
  } catch {
    throw new ApiError(0, "Can't reach the server");
  }
  let result;
  try {
    result = JSON.parse(text);
  } catch {
    // e.g. the reverse proxy's error page
    throw new ApiError(response.ok ? 502 : response.status, "Server error");
  }
  if (!response.ok) {
    throw new ApiError(response.status, result.error || "Server error");
  }
  return result;
};

export const api = {
  me: () => call<User>("GET", "me"),
  signIn: (username: string, password: string) =>
    call<User>("POST", "sign-in", { username, password }),
  signOut: () => call("POST", "sign-out"),
  redeemLink: (token: string, username: string, password: string) =>
    call<User>("POST", "redeem-link", { token, username, password }),
  changePassword: (current: string, next: string) =>
    call("POST", "password", { current, next }),

  list: () =>
    call<{ folders: Folder[]; designs: DesignMeta[] }>("GET", "designs"),
  get: (id: string) => call<Design>("GET", `designs/${id}`),
  getMeta: (id: string) => call<DesignMeta>("GET", `designs/${id}/meta`),
  create: (data: { name: string; folderId: string | null; copyOf?: string }) =>
    call<DesignMeta>("POST", "designs", data),
  update: (
    id: string,
    changes: {
      name?: string;
      folderId?: string | null;
      trashed?: boolean;
      shared?: boolean;
    },
  ) => call<DesignMeta>("PATCH", `designs/${id}`, changes),
  remove: (id: string) => call("DELETE", `designs/${id}`),
  /** `scene` is JSON text, so that it's what was drawn when it was made */
  saveScene: (
    id: string,
    scene: string,
    from: { baseVersion: number; writer: string; seq: number },
  ) =>
    call<DesignMeta>(
      "PUT",
      `designs/${id}/scene`,
      `{"scene":${scene},${JSON.stringify(from).slice(1)}`,
    ),
  saveThumbnail: (id: string, dataURL: string | null) =>
    call("PUT", `designs/${id}/thumbnail`, { dataURL }),
  getFile: (id: string, fileId: FileId) =>
    call<BinaryFileData>("GET", `designs/${id}/files/${fileId}`),
  saveFile: (id: string, file: BinaryFileData) =>
    call("PUT", `designs/${id}/files/${file.id}`, file),

  getShared: (token: string) =>
    call<{ name: string; scene: Scene }>("GET", `shared/${token}`),
  getSharedFile: (token: string, fileId: FileId) =>
    call<BinaryFileData>("GET", `shared/${token}/files/${fileId}`),

  createFolder: (name: string, parentId: string | null) =>
    call<Folder>("POST", "folders", { name, parentId }),
  updateFolder: (
    id: string,
    changes: { name?: string; parentId?: string | null },
  ) => call("PATCH", `folders/${id}`, changes),
  removeFolder: (id: string) => call("DELETE", `folders/${id}`),

  listUsers: () => call<OtherUser[]>("GET", "users"),
  invite: () => call<{ url: string }>("POST", "invites"),
  createResetLink: (id: string) =>
    call<{ url: string }>("POST", `users/${id}/reset-link`),
  setUserDisabled: (id: string, disabled: boolean) =>
    call("PATCH", `users/${id}`, { disabled }),
};

export const thumbnailUrl = (design: DesignMeta) =>
  `/api/designs/${design.id}/thumbnail?v=${design.version}`;

export const designUrl = (id: string) => `/?drawing=${id}`;

export const folderUrl = (id: string | null) => (id ? `/?folder=${id}` : "/");
