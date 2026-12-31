import { Excalidraw, MainMenu, useExcalidrawAPI } from "@excalidraw/excalidraw";
import { useEffect, useState } from "react";

import { fontProviders } from "../data/googleFonts";
import { useAppLangCode } from "../app-language/language-state";
import { useHandleAppTheme } from "../useHandleAppTheme";

import { api } from "./api";
import { loadImages } from "./images";
import { Message } from "./ui";

import type { Scene } from "./api";

const Viewer = ({
  token,
  name,
  scene,
}: {
  token: string;
  name: string;
  scene: Scene;
}) => {
  const excalidrawAPI = useExcalidrawAPI();
  const { editorTheme, appTheme, setAppTheme } = useHandleAppTheme();
  const [langCode] = useAppLangCode();
  const [initialData] = useState(() => ({ ...scene, scrollToContent: true }));

  useEffect(() => {
    document.title = `${name} | Excalidraw`;
    if (excalidrawAPI) {
      loadImages(excalidrawAPI, scene.elements, (id) =>
        api.getSharedFile(token, id),
      );
    }
  }, [excalidrawAPI, name, scene, token]);

  return (
    <div className="excalidraw-app" style={{ height: "100%" }}>
      <Excalidraw
        viewModeEnabled
        initialData={initialData}
        name={name}
        langCode={langCode}
        theme={editorTheme}
        onThemeChange={setAppTheme}
        fontProviders={fontProviders}
        detectScroll={false}
      >
        <MainMenu>
          <MainMenu.DefaultItems.Export />
          <MainMenu.DefaultItems.SaveAsImage />
          <MainMenu.DefaultItems.SearchMenu />
          <MainMenu.DefaultItems.ToggleTheme
            allowSystemTheme
            theme={appTheme}
          />
        </MainMenu>
      </Excalidraw>
    </div>
  );
};

/** A design as its view link shows it, to someone without an account. */
export const SharedView = ({ token }: { token: string }) => {
  const [design, setDesign] = useState<{ name: string; scene: Scene } | null>(
    null,
  );
  const [error, setError] = useState("");

  useEffect(() => {
    api.getShared(token).then(setDesign, (error) => setError(error.message));
  }, [token]);

  if (error) {
    return <Message title="Can't show this design">{error}</Message>;
  }
  return design ? <Viewer token={token} {...design} /> : null;
};
