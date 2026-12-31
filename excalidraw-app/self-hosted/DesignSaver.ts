import { clearAppStateForDatabase } from "@excalidraw/excalidraw/appState";
import {
  getNonDeletedElements,
  isInitializedImageElement,
} from "@excalidraw/element";
import { createStore, del, get, set } from "idb-keyval";

import type { ExcalidrawElement, FileId } from "@excalidraw/element/types";
import type {
  AppState,
  BinaryFileData,
  BinaryFiles,
} from "@excalidraw/excalidraw/types";

import { api, ApiError } from "./api";

import type { Design, DesignMeta } from "./api";

const SAVE_INTERVAL_MS = 1000;
const RETRY_MS = 5000;

export type SaveStatus =
  | { type: "saved" }
  | { type: "saving" }
  /** tried again by itself */
  | { type: "retrying"; message: string }
  | { type: "signed-out" }
  /** someone else's (or another tab's) changes are on the server */
  | { type: "conflict" }
  | { type: "failed"; message: string };

type Snapshot = {
  elements: readonly ExcalidrawElement[];
  appState: Partial<AppState>;
  files: BinaryFiles;
};

/** Changes the server doesn't have (yet), kept in the browser. */
export type Draft = {
  userId: string;
  baseVersion: number;
  /** JSON of a `Scene` */
  scene: string;
  /** images the server doesn't have either */
  files: BinaryFileData[];
  savedAt: number;
};

const draftStore = createStore("self-hosted-drafts", "drafts");

export const drafts = {
  get: async (designId: string, userId: string) => {
    try {
      const draft = await get<Draft>(designId, draftStore);
      return draft?.userId === userId ? draft : null;
    } catch (error) {
      console.error(error);
      return null;
    }
  },
  /** A browser without storage (private mode) saves to the server all the same */
  set: (designId: string, draft: Draft) =>
    set(designId, draft, draftStore).catch(console.error),
  remove: (designId: string) => del(designId, draftStore).catch(console.error),
};

const serializeScene = ({ elements, appState }: Omit<Snapshot, "files">) =>
  JSON.stringify({
    elements: getNonDeletedElements(elements).map((element) =>
      // images are uploaded before the scene, and one that failed to load
      // here may load the next time
      isInitializedImageElement(element) && element.status !== "saved"
        ? { ...element, status: "saved" }
        : element,
    ),
    appState: clearAppStateForDatabase(appState),
  });

/** Changes whenever what would be saved does. */
const getSignature = ({ elements, appState }: Omit<Snapshot, "files">) => {
  let signature = JSON.stringify(clearAppStateForDatabase(appState));
  for (const element of elements) {
    if (!element.isDeleted) {
      signature += `|${element.id}:${element.version}:${element.versionNonce}`;
    }
  }
  return signature;
};

/** Stores changes as a design of their own, next to the one they're from. */
export const saveAsCopy = async (
  design: DesignMeta,
  suffix: string,
  { scene, files }: Pick<Draft, "scene" | "files">,
) => {
  const copy = await api.create({
    name: `${design.name.slice(0, 150)} (${suffix})`,
    folderId: design.folderId,
    // for its images
    copyOf: design.id,
  });
  for (const file of files) {
    await api.saveFile(copy.id, file);
  }
  await api.saveScene(copy.id, scene, {
    baseVersion: copy.version,
    writer: crypto.randomUUID(),
    seq: 1,
  });
  return copy;
};

/**
 * Saves one design to the server as it's drawn: at most once a second, one
 * save at a time, and only onto the version that the changes were made to.
 */
export class DesignSaver {
  private latest: Snapshot | null = null;
  private savedSignature: string | null;
  private version: number;
  private uploadedFiles = new Map<FileId, number>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;
  private status: SaveStatus = { type: "saved" };
  /** tells this tab's saves from those of others (see the server) */
  private writer = crypto.randomUUID();
  private seq = 0;

  constructor(
    readonly design: DesignMeta,
    private readonly userId: string,
    /** what the editor starts with; null if it isn't saved (a draft) */
    saved: Omit<Snapshot, "files"> | null,
    private readonly callbacks: {
      onStatus: (status: SaveStatus) => void;
      onSaved: () => void;
    },
  ) {
    this.version = design.version;
    this.savedSignature = saved && getSignature(saved);
  }

  /** Called for every change in the editor, so it does next to nothing. */
  change(
    elements: readonly ExcalidrawElement[],
    appState: AppState,
    files: BinaryFiles,
  ) {
    this.latest = { elements, appState, files };
    this.schedule(SAVE_INTERVAL_MS);
  }

  /** The server has these images already. */
  markUploaded(files: readonly BinaryFileData[]) {
    for (const file of files) {
      this.uploadedFiles.set(file.id, file.version ?? 1);
    }
  }

  /** The editor is about to show what another device or tab saved. */
  replace(version: number, saved: Omit<Snapshot, "files">) {
    this.version = version;
    this.savedSignature = getSignature(saved);
    this.latest = null;
  }

  isNewer(design: DesignMeta) {
    return design.version > this.version;
  }

  hasUnsavedChanges() {
    return (
      !!this.running ||
      (!!this.latest && getSignature(this.latest) !== this.savedSignature)
    );
  }

  getUnsaved(): Pick<Draft, "scene" | "files"> | null {
    return (
      this.latest && {
        scene: serializeScene(this.latest),
        files: this.getNewFiles(this.latest),
      }
    );
  }

  /** Saves what's unsaved now, and resolves once that's done or has failed. */
  async flush() {
    this.clearTimer();
    await this.running;
    await this.run();
  }

  stop() {
    this.clearTimer();
  }

  /** The unsaved changes are dealt with otherwise: don't save or ask. */
  discard() {
    this.clearTimer();
    this.latest = null;
  }

  private schedule(delay: number) {
    if (!this.timer && this.status.type !== "conflict") {
      this.timer = setTimeout(() => {
        this.timer = null;
        this.run();
      }, delay);
    }
  }

  private clearTimer() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private setStatus(status: SaveStatus) {
    this.status = status;
    this.callbacks.onStatus(status);
  }

  private getNewFiles({ elements, files }: Snapshot) {
    const newFiles = new Map<FileId, BinaryFileData>();
    for (const element of elements) {
      const file =
        !element.isDeleted &&
        isInitializedImageElement(element) &&
        files[element.fileId];
      if (file && this.uploadedFiles.get(file.id) !== (file.version ?? 1)) {
        newFiles.set(file.id, file);
      }
    }
    return [...newFiles.values()];
  }

  private run() {
    if (!this.running && this.status.type !== "conflict") {
      this.running = this.save().finally(() => {
        this.running = null;
        if (
          this.status.type === "saved" &&
          this.latest &&
          getSignature(this.latest) !== this.savedSignature
        ) {
          // drawn on in the meantime
          this.schedule(SAVE_INTERVAL_MS);
        }
      });
    }
    return this.running;
  }

  private async save() {
    const { latest } = this;
    if (!latest) {
      return;
    }
    // elements are changed in place: read them all before waiting on anything
    const signature = getSignature(latest);
    if (signature === this.savedSignature) {
      if (this.status.type !== "saved") {
        this.setStatus({ type: "saved" });
      }
      return;
    }
    const scene = serializeScene(latest);
    const files = this.getNewFiles(latest);

    if (this.status.type === "saved") {
      this.setStatus({ type: "saving" });
    }
    await drafts.set(this.design.id, {
      userId: this.userId,
      baseVersion: this.version,
      scene,
      files,
      savedAt: Date.now(),
    });

    try {
      for (const file of files) {
        const version = file.version ?? 1;
        await api.saveFile(this.design.id, file);
        this.uploadedFiles.set(file.id, version);
      }
      const { version } = await api
        .saveScene(this.design.id, scene, {
          baseVersion: this.version,
          writer: this.writer,
          seq: ++this.seq,
        })
        .catch(async (error) => {
          // not a conflict if it's the same drawing
          if (error instanceof ApiError && error.status === 409) {
            const current = await api.get(this.design.id);
            if (JSON.stringify(current.scene) === scene) {
              return current;
            }
          }
          throw error;
        });
      this.version = version;
      this.savedSignature = signature;
      await drafts.remove(this.design.id);
      this.setStatus({ type: "saved" });
      this.callbacks.onSaved();
    } catch (error: any) {
      const status = error instanceof ApiError ? error.status : null;
      if (status === 409) {
        this.setStatus({ type: "conflict" });
      } else if (status === 401) {
        this.setStatus({ type: "signed-out" });
      } else if (status === 0 || status === 429 || (status && status >= 500)) {
        this.setStatus({ type: "retrying", message: error.message });
        this.schedule(RETRY_MS);
      } else {
        console.error(error);
        this.setStatus({ type: "failed", message: error.message });
      }
    }
  }
}

/** What to open: the server's design, with changes that never reached it. */
export const recoverDraft = async (
  design: Design,
  userId: string,
): Promise<
  | { type: "none" }
  /** made to this very version: carry on with them */
  | { type: "continue"; draft: Draft }
  /** the design has changed since: they're now in a design of their own */
  | { type: "copied"; copy: DesignMeta }
> => {
  const draft = await drafts.get(design.id, userId);
  if (!draft) {
    return { type: "none" };
  }
  if (draft.scene === JSON.stringify(design.scene)) {
    await drafts.remove(design.id);
    return { type: "none" };
  }
  if (draft.baseVersion === design.version && !design.deletedAt) {
    return { type: "continue", draft };
  }
  const copy = await saveAsCopy(design, "recovered changes", draft);
  await drafts.remove(design.id);
  return { type: "copied", copy };
};
