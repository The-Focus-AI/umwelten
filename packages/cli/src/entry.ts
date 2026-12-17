#!/usr/bin/env node
import "@umwelten/pi";
import { program } from "./cli.js";

const argv = [
  process.argv[0]!,
  process.argv[1]!,
  ...process.argv.slice(2).filter((arg) => arg !== "--"),
];

program.parseAsync(argv).catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
