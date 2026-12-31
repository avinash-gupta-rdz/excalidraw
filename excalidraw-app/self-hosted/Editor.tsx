import {
  CaptureUpdateAction,
  Excalidraw,
  exportScene,
  getNonDeletedElements,
  MainMenu,
  Region,
  restoreAppState,
  restoreElements,
  useExcalidrawAPI,
  WelcomeScreen,
} from "@excalidraw/excalidraw";
import {
  clearAppStateForLocalStorage,
  getDefaultAppState,
} from "@excalidraw/excalidraw/appState";
import { debounce, EVENT, preventUnload } from "@excalidraw/common";
import { CommandPalette } from "@excalidraw/excalidraw/components/CommandPalette/CommandPalette";
import { DEFAULT_CATEGORIES } from "@excalidraw/excalidraw/components/CommandPalette/categories";
import { LoadIcon } from "@excalidraw/excalidraw/components/icons";
import { useHandleLibrary } from "@excalidraw/excalidraw/data/library";
import { isElementLink } from "@excalidraw/element";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type {
  AppState,
  BinaryFileData,
  BinaryFiles,
  ExcalidrawProps,
} from "@excalidraw/excalidraw/types";

import { LanguageList } from "../app-language/LanguageList";
import { useAppLangCode } from "../app-language/language-state";
import { STORAGE_KEYS } from "../app_constants";
import { fontProviders } from "../data/googleFonts";
import { LibraryIndexedDBAdapter } from "../data/LocalData";
import { importFromLocalStorage } from "../data/localStorage";
import { useHandleAppTheme } from "../useHandleAppTheme";

import { api, designUrl, folderUrl } from "./api";
import { DesignSaver, drafts, saveAsCopy } from "./DesignSaver";
import { loadImages } from "./images";
import { SignInForm } from "./SignIn";
import { Field, Form, Modal } from "./ui";

import type { Design, Scene, User } from "./api";
import type { SaveStatus } from "./DesignSaver";

const THUMBNAIL_DELAY_MS = 2500;
const THUMBNAIL_SIZE = 480;

/** The tools' settings, which the designs opened in this browser share. */
const loadPreferences = () => {
  const defaults = getDefaultAppState();
  return {
    ...importFromLocalStorage().appState,
    // those which belong to the design that was open
    viewBackgroundColor: defaults.viewBackgroundColor,
    gridModeEnabled: defaults.gridModeEnabled,
    gridSize: defaults.gridSize,
    gridStep: defaults.gridStep,
    lockedMultiSelections: defaults.lockedMultiSelections,
    selectedElementIds: defaults.selectedElementIds,
    previousSelectedElementIds: defaults.previousSelectedElementIds,
    selectedGroupIds: defaults.selectedGroupIds,
    editingGroupId: defaults.editingGroupId,
    scrollX: defaults.scrollX,
    scrollY: defaults.scrollY,
    zoom: defaults.zoom,
  };
};

const savePreferences = debounce((appState: AppState) => {
  try {
    localStorage.setItem(
      STORAGE_KEYS.LOCAL_STORAGE_APP_STATE,
      JSON.stringify(clearAppStateForLocalStorage(appState)),
    );
  } catch (error) {
    console.error(error);
  }
}, 500);

const restoreScene = ({ elements, appState }: Scene) => ({
  elements: restoreElements(elements, null, {
    repairBindings: true,
    deleteInvisibleElements: true,
  }),
  appState: restoreAppState(appState, null),
});

const STATUS_TEXT: Record<SaveStatus["type"], string> = {
  saved: "Saved",
  saving: "Saving…",
  retrying: "Not saved – retrying",
  "signed-out": "Not saved – signed out",
  conflict: "Not saved – changed elsewhere",
  failed: "Not saved",
};

export const Editor = ({
  user,
  design,
  /** changes the server doesn't have, to go on with */
  draft,
  notice,
}: {
  user: User;
  design: Design;
  draft: { scene: Scene; files: BinaryFileData[] } | null;
  notice: string | null;
}) => {
  const excalidrawAPI = useExcalidrawAPI();
  const { editorTheme, appTheme, setAppTheme } = useHandleAppTheme();
  const [langCode] = useAppLangCode();
  const [name, setName] = useState(design.name);
  const [isRenaming, setIsRenaming] = useState(false);
  const [status, setStatus] = useState<SaveStatus>({ type: "saved" });

  const [initial] = useState(() => {
    const scene = restoreScene(
      draft?.scene ?? {
        elements: design.scene.elements,
        appState: design.scene.appState,
      },
    );
    return {
      elements: scene.elements,
      appState: {
        ...loadPreferences(),
        ...(draft?.scene ?? design.scene).appState,
        name: design.name,
      },
      files: Object.fromEntries(
        (draft?.files ?? []).map((file) => [file.id, file]),
      ),
      scrollToContent: true,
    };
  });

  const saveThumbnailRef = useRef<() => Promise<void>>(async () => {});
  const [scheduleThumbnail] = useState(() =>
    debounce(() => saveThumbnailRef.current(), THUMBNAIL_DELAY_MS),
  );
  const isThumbnailStaleRef = useRef(false);

  const [saver] = useState(
    () =>
      new DesignSaver(
        design,
        user.id,
        draft
          ? null
          : {
              elements: initial.elements,
              appState: restoreAppState(initial.appState, null),
            },
        {
          onStatus: setStatus,
          onSaved: () => {
            isThumbnailStaleRef.current = true;
            scheduleThumbnail();
          },
        },
      ),
  );

  const [images] = useState(() => {
    let finish = () => {};
    const loaded = new Promise<void>((resolve) => {
      finish = resolve;
    });
    return { loaded, finish, areLoaded: false };
  });

  saveThumbnailRef.current = async () => {
    if (!excalidrawAPI || !isThumbnailStaleRef.current) {
      return;
    }
    isThumbnailStaleRef.current = false;
    try {
      await images.loaded;
      const elements = getNonDeletedElements(excalidrawAPI.getSceneElements());
      const canvas =
        elements.length > 0 &&
        (await exportScene({
          type: "canvas",
          data: {
            elements,
            appState: excalidrawAPI.getAppState(),
            files: excalidrawAPI.getFiles(),
          },
          config: { maxWidthOrHeight: THUMBNAIL_SIZE, padding: 16 },
        }));
      await api.saveThumbnail(
        design.id,
        canvas ? canvas.toDataURL("image/png") : null,
      );
    } catch (error) {
      // the design itself is saved
      console.error(error);
    }
  };

  useHandleLibrary({ excalidrawAPI, adapter: LibraryIndexedDBAdapter });

  useEffect(() => {
    document.title = `${name} | Excalidraw`;
  }, [name]);

  const loadDesignImages = useCallback(
    async (elements: Scene["elements"]) => {
      if (excalidrawAPI) {
        await loadImages(
          excalidrawAPI,
          elements,
          (id) => api.getFile(design.id, id),
          (file) => saver.markUploaded([file]),
        );
      }
    },
    [excalidrawAPI, design.id, saver],
  );

  useEffect(() => {
    if (!excalidrawAPI) {
      return;
    }
    loadDesignImages(
      // a draft's own images are in the editor already
      initial.elements.filter(
        (element) =>
          element.type !== "image" ||
          !element.fileId ||
          !initial.files[element.fileId],
      ),
    ).finally(() => {
      images.areLoaded = true;
      images.finish();
    });
    if (notice) {
      excalidrawAPI.setToast({
        message: notice,
        duration: Infinity,
        closable: true,
      });
    }
  }, [excalidrawAPI, initial, images, loadDesignImages, notice]);

  // shows what was saved on another device, unless there are changes here
  const catchUp = useCallback(async () => {
    try {
      if (
        !excalidrawAPI ||
        saver.hasUnsavedChanges() ||
        !saver.isNewer(await api.getMeta(design.id))
      ) {
        return;
      }
      const current = await api.get(design.id);
      if (saver.hasUnsavedChanges()) {
        return;
      }
      const scene = restoreScene(current.scene);
      const appState = {
        viewBackgroundColor: scene.appState.viewBackgroundColor,
        gridModeEnabled: scene.appState.gridModeEnabled,
        gridSize: scene.appState.gridSize,
        gridStep: scene.appState.gridStep,
        lockedMultiSelections: scene.appState.lockedMultiSelections,
      };
      saver.replace(current.version, {
        elements: scene.elements,
        appState: scene.appState,
      });
      setName(current.name);
      excalidrawAPI.updateScene({
        elements: scene.elements,
        appState,
        captureUpdate: CaptureUpdateAction.NEVER,
      });
      await loadDesignImages(scene.elements);
    } catch (error) {
      // the next save tells
      console.error(error);
    }
  }, [excalidrawAPI, saver, design.id, loadDesignImages]);

  useEffect(() => {
    const onHide = () => {
      if (document.hidden) {
        saver.flush();
      } else {
        catchUp();
      }
    };
    const onFocus = () => catchUp();
    const onOnline = () => saver.flush();
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (saver.hasUnsavedChanges()) {
        saver.flush();
        preventUnload(event);
      }
    };
    document.addEventListener(EVENT.VISIBILITY_CHANGE, onHide);
    window.addEventListener(EVENT.FOCUS, onFocus);
    window.addEventListener("online", onOnline);
    window.addEventListener(EVENT.BEFORE_UNLOAD, onBeforeUnload);
    return () => {
      document.removeEventListener(EVENT.VISIBILITY_CHANGE, onHide);
      window.removeEventListener(EVENT.FOCUS, onFocus);
      window.removeEventListener("online", onOnline);
      window.removeEventListener(EVENT.BEFORE_UNLOAD, onBeforeUnload);
      saver.stop();
    };
  }, [saver, catchUp]);

  const onChange = useCallback(
    (elements: Scene["elements"], appState: AppState, files: BinaryFiles) => {
      saver.change(elements, appState, files);
      savePreferences(appState);
    },
    [saver],
  );

  const goHome = async () => {
    await saver.flush();
    if (!saver.hasUnsavedChanges()) {
      await saveThumbnailRef.current();
    }
    // asks first if there are unsaved changes
    window.location.assign(folderUrl(design.folderId));
  };

  const onExport: Required<ExcalidrawProps>["onExport"] = useCallback(
    async function* () {
      if (!images.areLoaded) {
        yield { type: "progress", message: "Loading images..." };
        await images.loaded;
      }
    },
    [images],
  );

  const UIOptions = useMemo(
    () => ({ canvasActions: { toggleTheme: true } }),
    [],
  );

  const statusText = STATUS_TEXT[status.type];
  const statusDetail = "message" in status ? status.message : undefined;

  return (
    <div className="excalidraw-app" style={{ height: "100%" }}>
      <Excalidraw
        initialData={initial}
        onChange={onChange}
        onExport={onExport}
        name={name}
        langCode={langCode}
        theme={editorTheme}
        onThemeChange={setAppTheme}
        fontProviders={fontProviders}
        UIOptions={UIOptions}
        libraryReturnUrl={window.location.origin + designUrl(design.id)}
        detectScroll={false}
        handleKeyboardGlobally={true}
        autoFocus={true}
        onLinkOpen={(element, event) => {
          if (element.link && isElementLink(element.link)) {
            event.preventDefault();
            excalidrawAPI?.setViewport({
              target: element.link,
              fit: "scale-down",
              animation: true,
            });
          }
        }}
      >
        <Region area="top-right">
          <Region.Item collapse="hide" priority={1} mobile="hide">
            <button
              type="button"
              className="sh-button sh-quiet sh-title"
              title="Rename"
              onClick={() => setIsRenaming(true)}
            >
              {name}
            </button>
          </Region.Item>
          <Region.Item priority={20}>
            <span
              className="sh-status"
              data-status={status.type}
              role="status"
              title={statusDetail}
            >
              {statusText}
            </span>
          </Region.Item>
          <Region.Item collapse="render" priority={10}>
            {({ collapsed }) => (
              <button
                type="button"
                className="sh-button"
                aria-label="My designs"
                title="My designs"
                onClick={goHome}
              >
                {collapsed ? LoadIcon : "My designs"}
              </button>
            )}
          </Region.Item>
        </Region>
        <MainMenu>
          <MainMenu.Item icon={LoadIcon} onSelect={goHome}>
            My designs
          </MainMenu.Item>
          <MainMenu.Item onSelect={() => setIsRenaming(true)}>
            Rename design
          </MainMenu.Item>
          <MainMenu.Separator />
          <MainMenu.DefaultItems.LoadScene />
          <MainMenu.DefaultItems.SaveToActiveFile />
          <MainMenu.DefaultItems.Export />
          <MainMenu.DefaultItems.SaveAsImage />
          <MainMenu.DefaultItems.CommandPalette className="highlighted" />
          <MainMenu.DefaultItems.SearchMenu />
          <MainMenu.DefaultItems.Help />
          <MainMenu.DefaultItems.ClearCanvas />
          <MainMenu.Separator />
          <MainMenu.DefaultItems.Preferences />
          <MainMenu.DefaultItems.ToggleTheme
            allowSystemTheme
            theme={appTheme}
          />
          <MainMenu.ItemCustom>
            <LanguageList style={{ width: "100%" }} />
          </MainMenu.ItemCustom>
          <MainMenu.DefaultItems.ChangeCanvasBackground />
        </MainMenu>
        <WelcomeScreen>
          <WelcomeScreen.Hints.MenuHint />
          <WelcomeScreen.Hints.ToolbarHint />
          <WelcomeScreen.Hints.HelpHint />
          <WelcomeScreen.Center>
            <WelcomeScreen.Center.Logo />
            <WelcomeScreen.Center.Heading>
              What you draw is saved to your designs.
            </WelcomeScreen.Center.Heading>
            <WelcomeScreen.Center.Menu>
              <WelcomeScreen.Center.MenuItemLoadScene />
              <WelcomeScreen.Center.MenuItemHelp />
            </WelcomeScreen.Center.Menu>
          </WelcomeScreen.Center>
        </WelcomeScreen>
        <CommandPalette
          customCommandPaletteItems={[
            {
              label: "My designs",
              category: DEFAULT_CATEGORIES.app,
              predicate: true,
              icon: LoadIcon,
              keywords: ["open", "folders", "home", "saved"],
              perform: goHome,
            },
          ]}
        />
      </Excalidraw>

      {isRenaming && (
        <Modal title="Rename design" onClose={() => setIsRenaming(false)}>
          <Form
            action="Rename"
            onCancel={() => setIsRenaming(false)}
            onSubmit={async (values) => {
              setName(
                (await api.update(design.id, { name: values.name })).name,
              );
              setIsRenaming(false);
            }}
          >
            <Field
              label="Name"
              name="name"
              maxLength={200}
              defaultValue={name}
              autoFocus
            />
          </Form>
        </Modal>
      )}

      {status.type === "signed-out" && (
        <Modal title="You've been signed out">
          <p>Sign in to save your latest changes. They're still here.</p>
          <SignInForm
            onSignIn={(newUser) => {
              if (newUser.id === user.id) {
                saver.flush();
              } else {
                window.location.assign("/");
              }
            }}
          />
        </Modal>
      )}

      {status.type === "conflict" && (
        <Modal title="This design was changed somewhere else">
          <p>
            Another tab or device saved it after you opened it here. Keep your
            version as a separate design, or drop your latest changes and load
            the other one.
          </p>
          <Form
            action="Keep mine as a copy"
            onSubmit={async () => {
              const unsaved = saver.getUnsaved();
              if (unsaved) {
                const copy = await saveAsCopy(
                  { ...design, name },
                  "my copy",
                  unsaved,
                );
                await drafts.remove(design.id);
                saver.discard();
                window.location.assign(designUrl(copy.id));
              }
            }}
          />
          <Form
            action="Drop my changes"
            isDanger
            onSubmit={async () => {
              await drafts.remove(design.id);
              saver.discard();
              window.location.reload();
            }}
          />
        </Modal>
      )}
    </div>
  );
};
