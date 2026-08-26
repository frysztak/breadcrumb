/**
 * Replaced by scripts/prepare-sharp-standalone.mjs while building the
 * standalone API.
 *
 * Keeping a no-op module in the source tree lets normal Bun/Node development
 * and TypeScript checks use the regular Sharp installation. The standalone
 * build preparation replaces this module with `type: "file"` imports for the
 * target architecture's native addon and libvips shared library.
 */
export const sharpAddonAssetPath: string | undefined = undefined;
export const sharpAddonFileName: string | undefined = undefined;
export const libvipsAssetPath: string | undefined = undefined;
export const libvipsFileName: string | undefined = undefined;
export const sharpRuntimePlatform: string | undefined = undefined;
