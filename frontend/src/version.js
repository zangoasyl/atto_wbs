// Die Fassung dieses Skripts. Beim Bündeln steht hier die aus lib/atto_wbs.rb (frontend/build.mjs); ungebündelt – in den
// Tests – gibt es keine. Ob sie zu der des Servers passt, prüft app/version.js.
export const BUNDLE_VERSION = globalThis.ATTO_WBS_VERSION ?? null;
