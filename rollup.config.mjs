import { readFileSync } from "node:fs";
import commonjs from "@rollup/plugin-commonjs";
import { nodeResolve } from "@rollup/plugin-node-resolve";
import typescript from "@rollup/plugin-typescript";
import { compile } from "sass";

const hostGlobals = {
  react: "PluginApi.React",
  "react-dom": "PluginApi.ReactDOM",
  "react-dom/client": "PluginApi.ReactDOMClient",
  "react-bootstrap": "PluginApi.libraries.Bootstrap",
  "@apollo/client": "PluginApi.libraries.Apollo",
  "react-router-dom": "PluginApi.libraries.ReactRouterDOM",
  "react-intl": "PluginApi.libraries.Intl",
};

function pluginAssets() {
  return {
    name: "glide-assets-and-host-contract",
    resolveId(id) {
      if (id.includes("jsx-runtime") || id.includes("jsx-dev-runtime"))
        this.error(`Unexpected JSX runtime import: ${id}`);
      return null;
    },
    load(id) {
      if (id.endsWith(".json"))
        return `export default ${JSON.stringify(JSON.parse(readFileSync(id, "utf8")))};`;
      if (id.endsWith(".svg?raw"))
        return `export default ${JSON.stringify(readFileSync(id.slice(0, -4), "utf8"))};`;
      if (id.endsWith(".scss")) return "";
      return null;
    },
    generateBundle(_options, bundle) {
      for (const id of this.getModuleIds()) {
        const normalized = id.replaceAll("\\", "/");
        if (
          /\/node_modules\/(react|react-dom|react-bootstrap|react-router|react-router-dom|react-intl|@apollo\/client)\//.test(
            normalized,
          )
        )
          this.error(`A host runtime was bundled: ${id}`);
      }
      const chunks = Object.values(bundle).filter(
        (item) => item.type === "chunk",
      );
      if (
        chunks.length !== 1 ||
        chunks[0].dynamicImports.length ||
        chunks[0].imports.some((id) => !Object.hasOwn(hostGlobals, id))
      )
        this.error(
          "The plugin must be one IIFE with only declared host imports.",
        );
      this.emitFile({
        type: "asset",
        fileName: "style.css",
        source: compile("src/style.scss", { style: "expanded" }).css,
      });
      this.emitFile({
        type: "asset",
        fileName: "glide-image-viewer.yml",
        source: readFileSync("src/glide-image-viewer.yml", "utf8"),
      });
    },
  };
}

export default {
  input: "src/main.ts",
  external: (id) => Object.hasOwn(hostGlobals, id),
  output: {
    file: "dist/main.js",
    format: "iife",
    name: "GlideImageViewer",
    globals: hostGlobals,
    inlineDynamicImports: true,
  },
  onwarn(warning) {
    throw new Error(warning.message);
  },
  plugins: [
    pluginAssets(),
    nodeResolve(),
    commonjs(),
    typescript({ noEmit: false, include: ["src/**/*"], outDir: "dist" }),
  ],
};
