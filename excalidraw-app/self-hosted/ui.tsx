import { useEffect, useRef, useState } from "react";

import type { ReactNode } from "react";

/** A modal of the browser's own: it keeps the focus in, and Escape closes it. */
export const Modal = ({
  title,
  onClose,
  children,
}: {
  title: string;
  /** without it, the modal can't be dismissed */
  onClose?: () => void;
  children: ReactNode;
}) => {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    if (!dialog.open) {
      dialog.showModal();
    }
  }, []);
  return (
    <dialog
      ref={ref}
      className="sh-modal"
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        onClose?.();
      }}
      // the editor under it listens for keys, too
      onKeyDown={(event) => event.stopPropagation()}
    >
      <h2>{title}</h2>
      {children}
    </dialog>
  );
};

export const ErrorText = ({ children }: { children: ReactNode }) =>
  children ? (
    <p className="sh-error" role="alert">
      {children}
    </p>
  ) : null;

/** A form that shows what went wrong, and can't be sent twice at once. */
export const Form = ({
  action,
  isDanger,
  onSubmit,
  onCancel,
  children,
}: {
  action: string;
  isDanger?: boolean;
  onSubmit: (values: Record<string, string>) => Promise<unknown>;
  onCancel?: () => void;
  children?: ReactNode;
}) => {
  const [error, setError] = useState("");
  const [isBusy, setIsBusy] = useState(false);
  return (
    <form
      className="sh-form"
      onSubmit={async (event) => {
        event.preventDefault();
        const values = Object.fromEntries(
          new FormData(event.currentTarget),
        ) as Record<string, string>;
        setIsBusy(true);
        setError("");
        try {
          await onSubmit(values);
        } catch (error: any) {
          setError(error.message);
        } finally {
          setIsBusy(false);
        }
      }}
    >
      {children}
      <ErrorText>{error}</ErrorText>
      <div className="sh-form-actions">
        {onCancel && (
          <button type="button" className="sh-button" onClick={onCancel}>
            Cancel
          </button>
        )}
        <button
          className={`sh-button ${isDanger ? "sh-danger" : "sh-primary"}`}
          disabled={isBusy}
        >
          {action}
        </button>
      </div>
    </form>
  );
};

export const Field = ({
  label,
  ...props
}: { label: string } & React.InputHTMLAttributes<HTMLInputElement>) => (
  <label className="sh-field">
    {label}
    <input required {...props} />
  </label>
);

/** Shown rather than only copied: the clipboard may be blocked. */
export const LinkField = ({ label, url }: { label: string; url: string }) => {
  const [isCopied, setIsCopied] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div className="sh-link">
      <label className="sh-field">
        {label}
        <input
          ref={ref}
          readOnly
          value={url}
          onFocus={(event) => event.currentTarget.select()}
        />
      </label>
      <button
        type="button"
        className="sh-button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(url);
            setIsCopied(true);
          } catch {
            ref.current?.focus();
          }
        }}
      >
        {isCopied ? "Copied" : "Copy"}
      </button>
    </div>
  );
};

export const Menu = ({
  label,
  trigger,
  items,
}: {
  label: string;
  trigger: ReactNode;
  items: (
    | { label: string; onSelect: () => void; isDanger?: boolean }
    | false
    | null
    | undefined
  )[];
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!isOpen) {
      return;
    }
    ref.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
    const close = (event: Event) => {
      if (
        event instanceof KeyboardEvent
          ? event.key === "Escape"
          : !ref.current?.contains(event.target as Node)
      ) {
        setIsOpen(false);
      }
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, [isOpen]);
  return (
    <div className="sh-menu" ref={ref}>
      <button
        type="button"
        className="sh-button sh-quiet"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        onClick={() => setIsOpen(!isOpen)}
      >
        {trigger}
      </button>
      {isOpen && (
        <div className="sh-menu-items" role="menu">
          {items.map(
            (item) =>
              item && (
                <button
                  key={item.label}
                  type="button"
                  role="menuitem"
                  className={item.isDanger ? "sh-danger-text" : undefined}
                  onClick={() => {
                    setIsOpen(false);
                    item.onSelect();
                  }}
                >
                  {item.label}
                </button>
              ),
          )}
        </div>
      )}
    </div>
  );
};

export const Message = ({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) => (
  <main className="sh-page sh-centered">
    <div className="sh-card">
      <h1>{title}</h1>
      {children}
    </div>
  </main>
);
