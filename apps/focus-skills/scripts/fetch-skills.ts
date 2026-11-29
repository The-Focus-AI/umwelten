/**
 * Fetch The-Focus-AI/standards `skills/` at the commit pinned in
 * `standards.json` into `./skills`. Updating skills = bump the pin and
 * redeploy; nothing is fetched at runtime.
 *
 *   pnpm --filter @umwelten/focus-skills fetch-skills
 */

import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile, cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const appDir = fileURLToPath(new URL("..", import.meta.url));

export async function fetchSkills(): Promise<string> {
  const pin = JSON.parse(await readFile(join(appDir, "standards.json"), "utf-8")) as {
    repository: string;
    commit: string;
    path: string;
  };
  if (!/^[0-9a-f]{40}$/.test(pin.commit)) throw new Error(`standards.json commit must be a full 40-character SHA, got ${pin.commit}`);
  const url = `https://codeload.github.com/${pin.repository}/tar.gz/${pin.commit}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url}: ${res.status} ${res.statusText}`);

  // The archive is untrusted data: unpack it in its own empty directory.
  const work = await mkdtemp(join(tmpdir(), "focus-skills-"));
  try {
    const archive = join(work, "standards.tgz");
    await writeFile(archive, Buffer.from(await res.arrayBuffer()));
    const out = join(work, "out");
    execFileSync("mkdir", [out]);
    const top = `${pin.repository.split("/")[1]}-${pin.commit}`;
    execFileSync("tar", ["-xzf", archive, "-C", out, "--no-same-owner", "--no-same-permissions", `${top}/${pin.path}`]);
    const dest = join(appDir, "skills");
    await rm(dest, { recursive: true, force: true });
    await cp(join(out, top, pin.path), dest, { recursive: true, verbatimSymlinks: true, filter: (src) => !src.endsWith("VENDORED.md") });
    return dest;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const dest = await fetchSkills();
  console.log(`skills → ${dest}`);
}
