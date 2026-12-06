/**
 * umwelten/substrate — Spatiotemporal composability runtime (`@umwelten/substrate`).
 */
export {
  Context,
  ContextDisposedError,
  createContext,
  CommittedView,
  serviceKey,
  mount,
  Loader,
  type Dispose,
  type EffectCallback,
  type Inverse,
  type Declaration,
  type DeclarationOptions,
  type Realm,
  type ServiceKey,
  type ComponentSpec,
  type Fiber,
  type Entry,
  type EntryStatus,
  type ImportModule,
  SHELL_PANEL_CONTRACT,
  SHELL_LAYOUT_CONTRACT,
  validateShellComponentSource,
  buildShellLlmsTxt,
  type ShellComponentValidationResult,
} from "@umwelten/substrate";
