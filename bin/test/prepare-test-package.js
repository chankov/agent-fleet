import { mkdirSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { prepareSharedTestPackage, testPackageDirectoryKey } from "./helpers/test-package.js";

const directory = process.env[testPackageDirectoryKey];
if (directory) {
  const started = performance.now();
  mkdirSync(directory, { mode: 0o700 });
  prepareSharedTestPackage(process.cwd(), directory);
  console.log(`Prepared shared test package in ${Math.round(performance.now() - started)} ms.`);
}
