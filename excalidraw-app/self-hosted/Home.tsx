import { useCallback, useEffect, useMemo, useState } from "react";

import { AccountDialog } from "./Account";
import { api, designUrl, folderUrl, thumbnailUrl } from "./api";
import { ErrorText, Field, Form, LinkField, Menu, Modal } from "./ui";

import type { DesignMeta, Folder, User } from "./api";

const TRASH = "trash";
const DRAG_TYPE = "application/x-design-item";

type Item = { kind: "design" | "folder"; id: string; name: string };

type Dialog =
  | { type: "new-folder" }
  | { type: "rename"; item: Item }
  | { type: "move"; item: Item }
  | { type: "share"; design: DesignMeta }
  | { type: "delete-folder"; folder: Folder }
  | { type: "delete-forever"; design: DesignMeta }
  | { type: "account" };

const readFolderFromUrl = () =>
  new URLSearchParams(window.location.search).get("folder");

const formatDate = (time: number) =>
  new Date(time).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, undefined, { numeric: true });

/** The folder's ancestors, from the top, and itself. */
const getPath = (folders: Folder[], id: string | null) => {
  const path: Folder[] = [];
  let folder = folders.find((folder) => folder.id === id);
  while (folder) {
    path.unshift(folder);
    const { parentId } = folder;
    folder = folders.find((folder) => folder.id === parentId);
  }
  return path;
};

const ShareDialog = ({
  design,
  onChange,
  onClose,
}: {
  design: DesignMeta;
  onChange: (design: DesignMeta) => void;
  onClose: () => void;
}) => (
  <Modal title={`Share “${design.name}”`} onClose={onClose}>
    {design.shareToken ? (
      <>
        <LinkField
          label="Anyone with this link can view the design, without an account. They can't change it."
          url={`${window.location.origin}/#view=${design.shareToken}`}
        />
        <Form
          action="Turn off link"
          isDanger
          onCancel={onClose}
          onSubmit={async () =>
            onChange(await api.update(design.id, { shared: false }))
          }
        />
      </>
    ) : (
      <Form
        action="Create view link"
        onCancel={onClose}
        onSubmit={async () =>
          onChange(await api.update(design.id, { shared: true }))
        }
      >
        <p>
          Only you can open this design. A view link shows it, as it is at the
          time, to anyone who has the link. You can turn it off again.
        </p>
      </Form>
    )}
  </Modal>
);

export const Home = ({ user }: { user: User }) => {
  const [folders, setFolders] = useState<Folder[]>([]);
  const [designs, setDesigns] = useState<DesignMeta[] | null>(null);
  const [folderId, setFolderId] = useState(readFolderFromUrl);
  const [query, setQuery] = useState("");
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [error, setError] = useState("");
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  const load = useCallback(async () => {
    const library = await api.list();
    setFolders(library.folders);
    setDesigns(library.designs);
  }, []);

  /** Runs an action without a form of its own, then shows the new state. */
  const attempt = useCallback(
    async (action?: () => Promise<unknown>) => {
      setError("");
      try {
        await action?.();
        await load();
      } catch (error: any) {
        if (error.status === 401) {
          window.location.reload();
        }
        setError(error.message);
      }
    },
    [load],
  );

  useEffect(() => {
    document.title = "My designs | Excalidraw";
    attempt();
    const onPopState = () => setFolderId(readFolderFromUrl());
    // coming back from a design, or from another device
    const onShow = () => {
      if (!document.hidden) {
        attempt();
      }
    };
    window.addEventListener("popstate", onPopState);
    window.addEventListener("pageshow", onShow);
    document.addEventListener("visibilitychange", onShow);
    return () => {
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener("pageshow", onShow);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [attempt]);

  const isTrash = folderId === TRASH;
  const path = useMemo(() => getPath(folders, folderId), [folders, folderId]);
  /** null at the top, also for a folder that no longer exists */
  const currentId = path.at(-1)?.id ?? null;

  const goTo = (id: string | null) => {
    window.history.pushState({}, "", folderUrl(id));
    setFolderId(id);
    setQuery("");
  };

  const search = query.trim().toLowerCase();
  const matches = ({ name }: { name: string }) =>
    name.toLowerCase().includes(search);
  const shownFolders = isTrash
    ? []
    : folders
        .filter(search ? matches : (folder) => folder.parentId === currentId)
        .sort(byName);
  const shownDesigns = (designs || []).filter(
    (design) =>
      !!design.deletedAt === isTrash &&
      (search ? matches(design) : isTrash || design.folderId === currentId),
  );

  const move = ({ kind, id }: Omit<Item, "name">, target: string | null) =>
    kind === "design"
      ? api.update(id, { folderId: target })
      : api.updateFolder(id, { parentId: target });

  const dragProps = (item: Item) => ({
    draggable: !isTrash,
    onDragStart: (event: React.DragEvent) => {
      event.dataTransfer.setData(DRAG_TYPE, JSON.stringify(item));
      event.dataTransfer.effectAllowed = "move";
    },
  });

  const dropProps = (target: string | null) => ({
    "data-drop": dropTarget === (target ?? "top") || undefined,
    onDragOver: (event: React.DragEvent) => {
      if (event.dataTransfer.types.includes(DRAG_TYPE)) {
        event.preventDefault();
        setDropTarget(target ?? "top");
      }
    },
    onDragLeave: () => setDropTarget(null),
    onDrop: (event: React.DragEvent) => {
      event.preventDefault();
      setDropTarget(null);
      const data = event.dataTransfer.getData(DRAG_TYPE);
      if (data) {
        const item: Item = JSON.parse(data);
        if (item.id !== target) {
          attempt(() => move(item, target));
        }
      }
    },
  });

  const createDesign = () =>
    attempt(async () => {
      const design = await api.create({
        name: "Untitled design",
        folderId: currentId,
      });
      window.location.assign(designUrl(design.id));
    });

  const close = () => setDialog(null);
  /** For the forms in dialogs, which show errors themselves. */
  const finish = async (action: Promise<unknown>) => {
    await action;
    await load();
    close();
  };

  const renderDialog = (dialog: Dialog) => {
    switch (dialog.type) {
      case "account":
        return <AccountDialog user={user} onClose={close} />;
      case "share":
        return (
          <ShareDialog
            design={dialog.design}
            onClose={close}
            onChange={(design) => {
              setDialog({ type: "share", design });
              load().catch((error) => setError(error.message));
            }}
          />
        );
      case "new-folder":
        return (
          <Modal title="New folder" onClose={close}>
            <Form
              action="Create"
              onCancel={close}
              onSubmit={({ name }) => finish(api.createFolder(name, currentId))}
            >
              <Field label="Name" name="name" maxLength={200} autoFocus />
            </Form>
          </Modal>
        );
      case "rename": {
        const { item } = dialog;
        return (
          <Modal title={`Rename “${item.name}”`} onClose={close}>
            <Form
              action="Rename"
              onCancel={close}
              onSubmit={({ name }) =>
                finish(
                  item.kind === "design"
                    ? api.update(item.id, { name })
                    : api.updateFolder(item.id, { name }),
                )
              }
            >
              <Field
                label="Name"
                name="name"
                maxLength={200}
                defaultValue={item.name}
                autoFocus
                onFocus={(event) => event.currentTarget.select()}
              />
            </Form>
          </Modal>
        );
      }
      case "move": {
        const { item } = dialog;
        const options = folders
          .map((folder) => ({ folder, path: getPath(folders, folder.id) }))
          // a folder can't go into itself
          .filter(({ path }) => !path.some(({ id }) => id === item.id))
          .map(({ folder, path }) => ({
            id: folder.id,
            name: path.map(({ name }) => name).join(" / "),
          }))
          .sort(byName);
        return (
          <Modal title={`Move “${item.name}”`} onClose={close}>
            <Form
              action="Move"
              onCancel={close}
              onSubmit={({ target }) => finish(move(item, target || null))}
            >
              <label className="sh-field">
                To
                <select name="target" defaultValue={currentId ?? ""} autoFocus>
                  <option value="">My designs</option>
                  {options.map(({ id, name }) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            </Form>
          </Modal>
        );
      }
      case "delete-folder":
        return (
          <Modal
            title={`Delete folder “${dialog.folder.name}”?`}
            onClose={close}
          >
            <Form
              action="Delete folder"
              isDanger
              onCancel={close}
              onSubmit={() => finish(api.removeFolder(dialog.folder.id))}
            >
              <p>
                No design is deleted: what's in the folder moves up one level.
              </p>
            </Form>
          </Modal>
        );
      case "delete-forever":
        return (
          <Modal
            title={`Delete “${dialog.design.name}” forever?`}
            onClose={close}
          >
            <Form
              action="Delete forever"
              isDanger
              onCancel={close}
              onSubmit={() => finish(api.remove(dialog.design.id))}
            >
              <p>This can't be undone.</p>
            </Form>
          </Modal>
        );
    }
  };

  return (
    <div className="sh-page">
      <header className="sh-header">
        <h1>My designs</h1>
        <input
          type="search"
          placeholder={isTrash ? "Search the trash" : "Search all folders"}
          aria-label="Search designs"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <button
          type="button"
          className="sh-button"
          onClick={() => goTo(isTrash ? null : TRASH)}
        >
          {isTrash ? "Leave trash" : "Trash"}
        </button>
        <Menu
          label="Account"
          trigger={user.username}
          items={[
            {
              label: user.isAdmin ? "Account and people" : "Account",
              onSelect: () => setDialog({ type: "account" }),
            },
            {
              label: "Sign out",
              onSelect: async () => {
                try {
                  await api.signOut();
                  window.location.assign("/");
                } catch (error: any) {
                  setError(error.message);
                }
              },
            },
          ]}
        />
      </header>
      <main>
        <div className="sh-toolbar">
          <nav aria-label="Folder">
            {isTrash ? (
              <span>Trash</span>
            ) : (
              [{ id: null, name: "My designs" }, ...path].map(
                ({ id, name }) => (
                  <button
                    key={id}
                    type="button"
                    className="sh-crumb"
                    aria-current={id === currentId ? "page" : undefined}
                    onClick={() => goTo(id)}
                    {...dropProps(id)}
                  >
                    {name}
                  </button>
                ),
              )
            )}
          </nav>
          {!isTrash && (
            <>
              <button
                type="button"
                className="sh-button"
                onClick={() => setDialog({ type: "new-folder" })}
              >
                New folder
              </button>
              <button
                type="button"
                className="sh-button sh-primary"
                onClick={createDesign}
              >
                New design
              </button>
            </>
          )}
        </div>
        <ErrorText>{error}</ErrorText>

        {shownFolders.length > 0 && (
          <ul className="sh-grid" aria-label="Folders">
            {shownFolders.map((folder) => {
              const item: Item = { ...folder, kind: "folder" };
              return (
                <li
                  key={folder.id}
                  className="sh-folder"
                  {...dragProps(item)}
                  {...dropProps(folder.id)}
                >
                  <button
                    type="button"
                    className="sh-open"
                    onClick={() => goTo(folder.id)}
                  >
                    <span aria-hidden="true">📁</span> {folder.name}
                  </button>
                  <Menu
                    label={`Actions for folder ${folder.name}`}
                    trigger="⋯"
                    items={[
                      {
                        label: "Rename",
                        onSelect: () => setDialog({ type: "rename", item }),
                      },
                      {
                        label: "Move",
                        onSelect: () => setDialog({ type: "move", item }),
                      },
                      {
                        label: "Delete folder",
                        isDanger: true,
                        onSelect: () =>
                          setDialog({ type: "delete-folder", folder }),
                      },
                    ]}
                  />
                </li>
              );
            })}
          </ul>
        )}

        {designs && !shownDesigns.length && (
          <p className="sh-empty">
            {search
              ? "No design has that name."
              : isTrash
              ? "The trash is empty."
              : shownFolders.length
              ? "No designs directly in this folder."
              : "Nothing here yet. Start with a new design."}
          </p>
        )}
        <ul className="sh-grid" aria-label="Designs">
          {shownDesigns.map((design) => {
            const item: Item = { ...design, kind: "design" };
            const preview = (
              <>
                <span className="sh-thumbnail">
                  {!!design.hasThumbnail && (
                    <img src={thumbnailUrl(design)} alt="" loading="lazy" />
                  )}
                </span>
                <strong>{design.name}</strong>
              </>
            );
            return (
              <li key={design.id} className="sh-design" {...dragProps(item)}>
                {isTrash ? (
                  <div className="sh-open">{preview}</div>
                ) : (
                  <a
                    className="sh-open"
                    href={designUrl(design.id)}
                    draggable={false}
                  >
                    {preview}
                  </a>
                )}
                <div className="sh-design-footer">
                  <small>
                    {search && !isTrash
                      ? `${
                          getPath(folders, design.folderId)
                            .map(({ name }) => name)
                            .join(" / ") || "My designs"
                        } · `
                      : design.shareToken && !isTrash
                      ? "Shared · "
                      : ""}
                    {formatDate(design.updatedAt)}
                  </small>
                  <Menu
                    label={`Actions for ${design.name}`}
                    trigger="⋯"
                    items={
                      isTrash
                        ? [
                            {
                              label: "Restore",
                              onSelect: () =>
                                attempt(() =>
                                  api.update(design.id, { trashed: false }),
                                ),
                            },
                            {
                              label: "Delete forever",
                              isDanger: true,
                              onSelect: () =>
                                setDialog({ type: "delete-forever", design }),
                            },
                          ]
                        : [
                            {
                              label: "Rename",
                              onSelect: () =>
                                setDialog({ type: "rename", item }),
                            },
                            {
                              label: "Duplicate",
                              onSelect: () =>
                                attempt(() =>
                                  api.create({
                                    name: `${design.name.slice(0, 190)} (copy)`,
                                    folderId: design.folderId,
                                    copyOf: design.id,
                                  }),
                                ),
                            },
                            {
                              label: "Move",
                              onSelect: () => setDialog({ type: "move", item }),
                            },
                            {
                              label: "Share",
                              onSelect: () =>
                                setDialog({ type: "share", design }),
                            },
                            {
                              label: "Move to trash",
                              isDanger: true,
                              onSelect: () =>
                                attempt(() =>
                                  api.update(design.id, { trashed: true }),
                                ),
                            },
                          ]
                    }
                  />
                </div>
              </li>
            );
          })}
        </ul>
      </main>
      {dialog && renderDialog(dialog)}
    </div>
  );
};
