/** excalidraw.com's font CDN, see scripts/woff2/woff2-vite-plugins.js */
const FONTS_CDN = "https://excalidraw.nyc3.cdn.digitaloceanspaces.com/oss/";

const ENTRY = 'src="index.tsx"';

/**
 * Builds the self-hosted app (excalidraw-app/self-hosted) in place of
 * excalidraw.com's: with its own entry, no analytics, and the fonts from the
 * host itself. Goes after `woff2BrowserPlugin`.
 */
export const selfHostedPlugin = () => [
  {
    name: "self-hosted-entry",
    transformIndexHtml: {
      order: "pre" as const,
      handler: (html: string) => {
        if (!html.includes(ENTRY)) {
          throw new Error(`Self-hosted build: no ${ENTRY} in index.html`);
        }
        return html
          .replace(ENTRY, 'src="self-hosted/index.tsx"')
          .replace(/<link rel="canonical"[^>]*>/, "")
          .replace(
            /<!-- 100% privacy friendly analytics -->[\s\S]*?<\/script>/,
            "",
          );
      },
    },
  },
  {
    name: "self-hosted-fonts",
    enforce: "pre" as const,
    transform(code: string, id: string) {
      if (id.endsWith("/excalidraw/fonts/fonts.css")) {
        // The app's UI font. The local file each names second isn't part of
        // excalidraw.com's build, so point to where it is.
        return code
          .replace(
            new RegExp(
              `url\\(${FONTS_CDN}[^)]*\\)\\s*format\\("woff2"\\),`,
              "g",
            ),
            "",
          )
          .replace(/url\(\.\/(Assistant-)/g, "url(../fonts/Assistant/$1");
      }
    },
    transformIndexHtml: {
      order: "post" as const,
      handler: (html: string) => html.replaceAll(FONTS_CDN, "/"),
    },
  },
];
