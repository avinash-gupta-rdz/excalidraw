import { isInitializedImageElement } from "@excalidraw/element";

import type { ExcalidrawElement, FileId } from "@excalidraw/element/types";
import type {
  BinaryFileData,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";

import { updateStaleImageStatuses } from "../data/FileManager";

const PARALLEL_REQUESTS = 6;

/** Loads the images of a scene into the editor, each as soon as it's here. */
export const loadImages = async (
  excalidrawAPI: ExcalidrawImperativeAPI,
  elements: readonly ExcalidrawElement[],
  getFile: (id: FileId) => Promise<BinaryFileData>,
  onLoaded?: (file: BinaryFileData) => void,
) => {
  const present = excalidrawAPI.getFiles();
  const ids = new Set<FileId>();
  for (const element of elements) {
    if (isInitializedImageElement(element) && !present[element.fileId]) {
      ids.add(element.fileId);
    }
  }
  const queue = [...ids];
  const erroredFiles = new Map<FileId, true>();
  const work = async () => {
    for (let id = queue.shift(); id; id = queue.shift()) {
      try {
        const file = await getFile(id);
        onLoaded?.(file);
        excalidrawAPI.addFiles([file]);
      } catch (error) {
        console.error(error);
        erroredFiles.set(id, true);
      }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL_REQUESTS }, work));
  updateStaleImageStatuses({
    excalidrawAPI,
    erroredFiles,
    elements: excalidrawAPI.getSceneElementsIncludingDeleted(),
  });
};
