export {
  Context,
  ContextDisposedError,
  createContext,
  type Dispose,
  type EffectCallback,
  type Inverse,
} from "./context.js";
export {
  CommittedView,
  serviceKey,
  type Declaration,
  type DeclarationOptions,
  type Realm,
  type ServiceKey,
} from "./services.js";
export { mount, type ComponentSpec, type Fiber } from "./component.js";
export {
  Loader,
  type Entry,
  type EntryStatus,
  type ImportModule,
} from "./loader.js";
export {
  THEME_PRESETS,
  DENSITY_PRESETS,
  parseDesignMd,
  compileThemeCss,
  serializeDesignMd,
  resolveTheme,
  applyThemeToDocument,
  cloneTheme,
  isDarkColor,
  type DensityId,
  type ShellTheme,
  type ShellThemeColors,
  type ShellThemeFonts,
  type ShellThemeShape,
  type ShellThemeSpacing,
  type ShellThemeTypography,
} from "./theme.js";
export {
  SHELL_PANEL_CONTRACT,
  SHELL_LAYOUT_CONTRACT,
  validateShellComponentSource,
  buildShellLlmsTxt,
  type ShellComponentValidationResult,
} from "./contract.js";
export {
  SHELL_EVENTS,
  emitShellEvent,
  onShellEvent,
  svgEl,
  el,
  createPanelHead,
  createEmptyState,
  createErrorBanner,
  type ShellEventName,
  type ShellChild,
  type ElProps,
} from "./ui.js";
export {
  ensureAttachmentStyles,
  classifyMime,
  formatBytes,
  formatSeconds,
  uint8ToBase64,
  blobToBase64,
  blobTo16kMonoWavBase64,
  renderMessageAttachments,
  createChatAttachmentController,
  type BrowserAttachmentKind,
  type AttachmentPreviewFramePayload,
  type AttachmentWirePayload,
  type RenderedAttachmentMeta,
  type PendingAttachmentEntry,
  type ChatAttachmentControllerOptions,
  type ChatAttachmentController,
} from "./attachments.js";
