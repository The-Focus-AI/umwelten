import { transform } from "esbuild";
import {
  GALLERY_CATALOG,
  createGalleryHandler,
  startSubstrateGallery as startSubstrateGalleryCore,
  type GalleryItemMeta,
} from "@umwelten/substrate/serve/gallery";

async function transpileTs(source: string): Promise<string> {
  const result = await transform(source, {
    loader: "ts",
    format: "esm",
    target: "es2022",
    sourcemap: false,
  });
  return result.code;
}

/**
 * Start the interactive Substrate Gallery HTTP server backed by esbuild TypeScript transpilation.
 */
export async function startSubstrateGallery(options?: {
  port?: number;
  host?: string;
  substrateRoot?: string;
}): Promise<{
  url: string;
  port: number;
  close: () => Promise<void>;
}> {
  return startSubstrateGalleryCore({
    transpile: transpileTs,
    ...(options?.port !== undefined ? { port: options.port } : {}),
    ...(options?.host ? { host: options.host } : {}),
    ...(options?.substrateRoot ? { substrateRoot: options.substrateRoot } : {}),
  });
}

export { GALLERY_CATALOG, createGalleryHandler, type GalleryItemMeta };
