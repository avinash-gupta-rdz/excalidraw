import { randomBytes, randomUUID } from "node:crypto";

import { transaction } from "./db.mjs";
import { HttpError } from "./http.mjs";

const EMPTY_SCENE = JSON.stringify({ elements: [], appState: {} });

const checkName = (name) => {
  const trimmed = typeof name === "string" ? name.trim() : "";
  if (!trimmed || trimmed.length > 200) {
    throw new HttpError(400, "Enter a name of up to 200 characters");
  }
  return trimmed;
};

const checkFileId = (id) => {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
    throw new HttpError(400, "Invalid file id");
  }
  return id;
};

const META = `id, name, folder_id AS folderId, version, created_at AS createdAt,
  updated_at AS updatedAt, deleted_at AS deletedAt, share_token AS shareToken,
  thumbnail IS NOT NULL AS hasThumbnail`;

/** Every query is limited to `userId`: other people's ids are "not found". */
export const createDesigns = (db) => {
  const getMeta = (userId, id) => {
    const design = db
      .prepare(`SELECT ${META} FROM designs WHERE id = ? AND user_id = ?`)
      .get(id, userId);
    if (!design) {
      throw new HttpError(404, "Design not found");
    }
    return design;
  };

  const checkFolder = (userId, id) => {
    if (id === null) {
      return null;
    }
    const folder =
      typeof id === "string" &&
      db
        .prepare("SELECT * FROM folders WHERE id = ? AND user_id = ?")
        .get(id, userId);
    if (!folder) {
      throw new HttpError(404, "Folder not found");
    }
    return folder.id;
  };

  const getFile = (designId, fileId) => {
    const file = db
      .prepare("SELECT data FROM files WHERE design_id = ? AND id = ?")
      .get(designId, checkFileId(fileId));
    if (!file) {
      throw new HttpError(404, "Image not found");
    }
    return file.data;
  };

  const getShared = (token) => {
    const design = db
      .prepare(
        `SELECT d.id, d.name, d.scene FROM designs d
         JOIN users u ON u.id = d.user_id
         WHERE d.share_token = ? AND d.deleted_at IS NULL AND NOT u.disabled`,
      )
      .get(token);
    if (!design) {
      throw new HttpError(404, "This link doesn't work any more");
    }
    return design;
  };

  return {
    list: (userId) => ({
      folders: db
        .prepare(
          "SELECT id, name, parent_id AS parentId FROM folders WHERE user_id = ?",
        )
        .all(userId),
      designs: db
        .prepare(
          `SELECT ${META} FROM designs WHERE user_id = ? ORDER BY updated_at DESC`,
        )
        .all(userId),
    }),

    getMeta,

    get: (userId, id) => {
      const meta = getMeta(userId, id);
      const { scene } = db
        .prepare("SELECT scene FROM designs WHERE id = ?")
        .get(id);
      return { ...meta, scene: JSON.parse(scene) };
    },

    create: (userId, { name, folderId = null, copyOf }) =>
      transaction(db, () => {
        const id = randomUUID();
        const now = Date.now();
        const source = copyOf ? getMeta(userId, copyOf) : null;
        db.prepare(
          `INSERT INTO designs
             (id, user_id, folder_id, name, scene, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          userId,
          checkFolder(userId, folderId),
          checkName(name),
          EMPTY_SCENE,
          now,
          now,
        );
        if (source) {
          db.prepare(
            `UPDATE designs SET (scene, thumbnail) =
               (SELECT scene, thumbnail FROM designs WHERE id = ?) WHERE id = ?`,
          ).run(source.id, id);
          db.prepare(
            `INSERT INTO files (design_id, id, data)
             SELECT ?, id, data FROM files WHERE design_id = ?`,
          ).run(id, source.id);
        }
        return getMeta(userId, id);
      }),

    /**
     * Stores a scene made from version `baseVersion`. If another tab or
     * device has saved since, it's refused rather than overwriting that.
     * A tab whose own earlier save got through without it hearing back (a
     * dropped connection) isn't in conflict with itself.
     */
    saveScene: (userId, id, { scene, baseVersion, writer, seq }) => {
      if (
        !scene ||
        !Array.isArray(scene.elements) ||
        !scene.appState ||
        typeof scene.appState !== "object" ||
        !Number.isInteger(baseVersion) ||
        !Number.isInteger(seq) ||
        typeof writer !== "string" ||
        !writer ||
        writer.length > 64
      ) {
        throw new HttpError(400, "Invalid design");
      }
      const design = getMeta(userId, id);
      if (design.deletedAt) {
        throw new HttpError(410, "This design is in the trash");
      }
      const { changes } = db
        .prepare(
          `UPDATE designs SET scene = ?, version = version + 1, writer = ?,
             writer_seq = ?, updated_at = ?
           WHERE id = ? AND user_id = ? AND deleted_at IS NULL
             AND (version = ? OR (writer = ? AND writer_seq < ?))`,
        )
        .run(
          JSON.stringify({
            elements: scene.elements,
            appState: scene.appState,
          }),
          writer,
          seq,
          Date.now(),
          id,
          userId,
          baseVersion,
          writer,
          seq,
        );
      if (!changes) {
        throw new HttpError(409, "This design was changed somewhere else", {
          version: design.version,
        });
      }
      return getMeta(userId, id);
    },

    update: (userId, id, changes) =>
      transaction(db, () => {
        const design = getMeta(userId, id);
        const next = {
          name: "name" in changes ? checkName(changes.name) : design.name,
          folderId:
            "folderId" in changes
              ? checkFolder(userId, changes.folderId)
              : design.folderId,
          deletedAt: design.deletedAt,
          shareToken: design.shareToken,
        };
        if ("trashed" in changes) {
          next.deletedAt = changes.trashed ? Date.now() : null;
        }
        if ("shared" in changes) {
          next.shareToken = changes.shared
            ? design.shareToken || randomBytes(24).toString("base64url")
            : null;
        }
        db.prepare(
          `UPDATE designs SET name = ?, folder_id = ?, deleted_at = ?,
             share_token = ? WHERE id = ?`,
        ).run(next.name, next.folderId, next.deletedAt, next.shareToken, id);
        return getMeta(userId, id);
      }),

    /** Only from the trash, so that one wrong click can't lose a design. */
    remove: (userId, id) => {
      if (!getMeta(userId, id).deletedAt) {
        throw new HttpError(400, "Move the design to the trash first");
      }
      db.prepare("DELETE FROM designs WHERE id = ?").run(id);
    },

    getThumbnail: (userId, id) => {
      getMeta(userId, id);
      const { thumbnail } = db
        .prepare("SELECT thumbnail FROM designs WHERE id = ?")
        .get(id);
      if (!thumbnail) {
        throw new HttpError(404, "No thumbnail");
      }
      return thumbnail;
    },

    setThumbnail: (userId, id, { dataURL }) => {
      getMeta(userId, id);
      const match =
        dataURL === null
          ? null
          : /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(dataURL);
      if (dataURL !== null && !match) {
        throw new HttpError(400, "Invalid thumbnail");
      }
      db.prepare("UPDATE designs SET thumbnail = ? WHERE id = ?").run(
        match ? Buffer.from(match[1], "base64") : null,
        id,
      );
    },

    getFile: (userId, id, fileId) => {
      getMeta(userId, id);
      return getFile(id, fileId);
    },

    saveFile: (userId, id, fileId, file) => {
      getMeta(userId, id);
      checkFileId(fileId);
      if (
        typeof file.dataURL !== "string" ||
        !file.dataURL.startsWith("data:") ||
        typeof file.mimeType !== "string"
      ) {
        throw new HttpError(400, "Invalid image");
      }
      db.prepare(
        "INSERT OR REPLACE INTO files (design_id, id, data) VALUES (?, ?, ?)",
      ).run(
        id,
        fileId,
        JSON.stringify({
          id: fileId,
          mimeType: file.mimeType,
          dataURL: file.dataURL,
          created: Number(file.created) || Date.now(),
          version: Number(file.version) || 1,
        }),
      );
    },

    getShared: (token) => {
      const { name, scene } = getShared(token);
      return { name, scene: JSON.parse(scene) };
    },
    getSharedFile: (token, fileId) => getFile(getShared(token).id, fileId),

    createFolder: (userId, { name, parentId = null }) => {
      const folder = {
        id: randomUUID(),
        name: checkName(name),
        parentId: checkFolder(userId, parentId),
      };
      db.prepare(
        "INSERT INTO folders (id, user_id, parent_id, name) VALUES (?, ?, ?, ?)",
      ).run(folder.id, userId, folder.parentId, folder.name);
      return folder;
    },

    updateFolder: (userId, id, changes) =>
      transaction(db, () => {
        checkFolder(userId, id);
        if ("name" in changes) {
          db.prepare("UPDATE folders SET name = ? WHERE id = ?").run(
            checkName(changes.name),
            id,
          );
        }
        if ("parentId" in changes) {
          const parentId = checkFolder(userId, changes.parentId);
          let ancestor = parentId;
          while (ancestor) {
            if (ancestor === id) {
              throw new HttpError(400, "A folder can't be inside itself");
            }
            ancestor = db
              .prepare("SELECT parent_id FROM folders WHERE id = ?")
              .get(ancestor).parent_id;
          }
          db.prepare("UPDATE folders SET parent_id = ? WHERE id = ?").run(
            parentId,
            id,
          );
        }
      }),

    /** What's inside moves up to the parent folder: no design is deleted. */
    removeFolder: (userId, id) =>
      transaction(db, () => {
        checkFolder(userId, id);
        const { parent_id: parentId } = db
          .prepare("SELECT parent_id FROM folders WHERE id = ?")
          .get(id);
        db.prepare("UPDATE designs SET folder_id = ? WHERE folder_id = ?").run(
          parentId,
          id,
        );
        db.prepare("UPDATE folders SET parent_id = ? WHERE parent_id = ?").run(
          parentId,
          id,
        );
        db.prepare("DELETE FROM folders WHERE id = ?").run(id);
      }),
  };
};
