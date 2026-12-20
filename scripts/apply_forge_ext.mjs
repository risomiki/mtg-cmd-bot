#!/usr/bin/env node
/**
 * Applies MtgCmdBot's Forge customizations (commander-hooks.patch + Java overlay)
 * onto an upstream Card-Forge/forge checkout located at ./forge (or --forge-dir).
 *
 * Works identically on Windows and Linux (GitHub Actions).
 *
 * Usage:
 *   node scripts/apply_forge_ext.mjs [--forge-dir forge] [--skip-patch-if-applied]
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

function parseArgs(argv) {
  const opts = {
    forgeDir: path.join(REPO_ROOT, "forge"),
    skipPatchIfApplied: true,
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--forge-dir" && argv[i + 1]) {
      opts.forgeDir = path.resolve(argv[++i]);
    } else if (argv[i] === "--strict") {
      opts.skipPatchIfApplied = false;
    }
  }
  return opts;
}

function copyDirRecursive(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, dstPath);
    } else {
      fs.copyFileSync(srcPath, dstPath);
      console.log(`  copied: ${path.relative(REPO_ROOT, dstPath)}`);
    }
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const extDir = path.join(REPO_ROOT, "forge-ext");
  const patchPath = path.join(extDir, "commander-hooks.patch");
  const overlayDir = path.join(extDir, "overlay");

  if (!fs.existsSync(opts.forgeDir)) {
    throw new Error(`Forge directory not found: ${opts.forgeDir}`);
  }
  if (!fs.existsSync(patchPath)) {
    throw new Error(`Patch file not found: ${patchPath}`);
  }

  // 1. Check if patch is already applied
  let alreadyApplied = false;
  try {
    execFileSync("git", ["-C", opts.forgeDir, "apply", "--reverse", "--check", patchPath], {
      stdio: "ignore",
    });
    alreadyApplied = true;
  } catch {
    alreadyApplied = false;
  }

  if (alreadyApplied && opts.skipPatchIfApplied) {
    console.log("Forge hook patch is already applied. Skipping patch step.");
  } else {
    console.log(`Applying patch: ${path.relative(REPO_ROOT, patchPath)}`);
    execFileSync("git", ["-C", opts.forgeDir, "apply", "--check", patchPath], {
      stdio: "inherit",
    });
    execFileSync("git", ["-C", opts.forgeDir, "apply", patchPath], {
      stdio: "inherit",
    });
  }

  // 2. Copy overlay Java sources
  if (fs.existsSync(overlayDir)) {
    console.log("Copying commander Java overlay files...");
    copyDirRecursive(overlayDir, opts.forgeDir);
  }

  console.log("Forge customization applied successfully.");
}

main();
