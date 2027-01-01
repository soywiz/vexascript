import type { Plugin } from "esbuild";
import type { VexaScriptPluginOptions } from "./vite.js";

export type { VexaScriptPluginOptions } from "./vite.js";
export declare function vexascript(options?: VexaScriptPluginOptions): Plugin;
export default vexascript;
