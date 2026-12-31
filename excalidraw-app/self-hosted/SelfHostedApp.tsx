import { ExcalidrawAPIProvider } from "@excalidraw/excalidraw";
import { Component, useEffect, useState } from "react";

import { appJotaiStore, Provider } from "../app-jotai";

import "../index.scss";

import { api, ApiError } from "./api";
import { recoverDraft } from "./DesignSaver";
import { Editor } from "./Editor";
import { Home } from "./Home";
import { SharedView } from "./SharedView";
import { RedeemLinkPage, SignInForm } from "./SignIn";
import { Message } from "./ui";

import "./selfHosted.scss";

import type { User } from "./api";

import type { ReactNode } from "react";

const readLink = () => {
  const match = /^#(invite|reset|view)=([\w-]+)$/.exec(window.location.hash);
  return match && { kind: match[1], token: match[2] };
};

const Failure = ({ title, error }: { title: string; error: Error }) => (
  <Message title={title}>
    <p>{error.message}</p>
    <div className="sh-form-actions">
      <a className="sh-button" href="/">
        My designs
      </a>
      <button
        type="button"
        className="sh-button sh-primary"
        onClick={() => window.location.reload()}
      >
        Try again
      </button>
    </div>
  </Message>
);

class ErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    return this.state.error ? (
      <Failure title="Something went wrong" error={this.state.error} />
    ) : (
      this.props.children
    );
  }
}

const loadDesign = async (id: string, user: User) => {
  const design = await api.get(id);
  const recovered = await recoverDraft(design, user.id);
  if (design.deletedAt) {
    throw new Error("This design is in the trash. Restore it to open it.");
  }
  return {
    design,
    draft:
      recovered.type === "continue"
        ? {
            scene: JSON.parse(recovered.draft.scene),
            files: recovered.draft.files,
          }
        : null,
    notice:
      recovered.type === "copied"
        ? `Changes that weren't saved the last time are in “${recovered.copy.name}”.`
        : null,
  };
};

const DesignPage = ({ id, user }: { id: string; user: User }) => {
  const [loaded, setLoaded] = useState<Awaited<
    ReturnType<typeof loadDesign>
  > | null>(null);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    // once, also when effects run twice (in development): it may recover a
    // draft
    let isCurrent = true;
    const timer = setTimeout(() => {
      loadDesign(id, user).then(
        (result) => isCurrent && setLoaded(result),
        (error) => isCurrent && setError(error),
      );
    });
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [id, user]);

  if (error) {
    return <Failure title="Can't open this design" error={error} />;
  }
  return loaded ? <Editor user={user} {...loaded} /> : null;
};

const Pages = () => {
  const [link, setLink] = useState(readLink);
  const [user, setUser] = useState<User | "none" | null>(null);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    // a link opened in this very tab
    const onHashChange = () => {
      if (readLink()) {
        window.location.reload();
      }
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  useEffect(() => {
    if (!link) {
      api.me().then(setUser, (error) => {
        if (error instanceof ApiError && error.status === 401) {
          setUser("none");
        } else {
          setError(error);
        }
      });
    }
  }, [link]);

  if (link?.kind === "view") {
    return <SharedView token={link.token} />;
  }
  if (link) {
    return (
      <RedeemLinkPage
        kind={link.kind as "invite" | "reset"}
        token={link.token}
        onSignIn={() => {
          window.history.replaceState({}, "", "/");
          setLink(null);
        }}
      />
    );
  }
  if (error) {
    return <Failure title="Can't open Excalidraw" error={error} />;
  }
  if (!user) {
    return null;
  }
  if (user === "none") {
    return (
      <Message title="Sign in">
        <SignInForm onSignIn={setUser} />
      </Message>
    );
  }
  const drawing = new URLSearchParams(window.location.search).get("drawing");
  return drawing ? (
    <DesignPage id={drawing} user={user} />
  ) : (
    <Home user={user} />
  );
};

export const SelfHostedApp = () => (
  <ErrorBoundary>
    <Provider store={appJotaiStore}>
      <ExcalidrawAPIProvider>
        <Pages />
      </ExcalidrawAPIProvider>
    </Provider>
  </ErrorBoundary>
);
