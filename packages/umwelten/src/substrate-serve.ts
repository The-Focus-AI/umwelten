/**
 * umwelten/substrate/serve — Host-agnostic Umwelten Shell server contract (`@umwelten/substrate/serve`).
 */
export {
  listShellComponents,
  registerShellResources,
  resolveShellRequest,
  createShellHandler,
  type BuiltInComponentRef,
  type ShellManifestEntry,
  type ShellServeOptions,
  type ShellResponse,
  type TranspileFn,
  SHELL_PANEL_CONTRACT,
  SHELL_LAYOUT_CONTRACT,
  validateShellComponentSource,
  buildShellLlmsTxt,
  type ShellComponentValidationResult,
} from "@umwelten/substrate/serve";
export {
  GALLERY_CATALOG,
  createGalleryHandler,
  startSubstrateGallery,
  type GalleryItemMeta,
  type GalleryOptions,
} from "@umwelten/substrate/serve/gallery";
