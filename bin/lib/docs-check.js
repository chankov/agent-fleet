// docs-check.js — read-only structure check for a living-specification docs tree.
//
// The model is defined in catalog/rules/docs/docs-maintenance.md. This checks
// only what is mechanical; it never judges whether a statement is true.

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const MODULE_FILES = ["README.md", "requirements.md", "design.md", "CHANGELOG.md"];
const TOPIC_FILE = /^(?:design|requirements)-[a-z0-9-]+\.md$/;
const WORD_LIMITS = [[/^design(?:-|\.)/, 5000], [/^requirements(?:-|\.)/, 10000]];
const SKIPPED = new Set([".git", "node_modules"]);
const RECORD_KINDS = ["ideas", "prds", "plans"];

const isDir = (path) => existsSync(path) && statSync(path).isDirectory();
const inside = (root, path) => path === root || path.startsWith(root + sep);

function markdownFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (SKIPPED.has(entry.name)) return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return markdownFiles(path);
    return entry.isFile() && entry.name.endsWith(".md") ? [path] : [];
  });
}

/** Blank out fenced blocks and inline code, keeping line numbers. */
function withoutCode(text) {
  let fence = null;
  return text.split("\n").map((line) => {
    const marker = line.match(/^\s*(?:>\s*)?(`{3,}|~{3,})/)?.[1];
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = null;
      return "";
    }
    if (marker) { fence = marker; return ""; }
    return line.replace(/(`+)(?!`).*?[^`]\1(?!`)/g, "");
  });
}

/** Heading text as GitHub turns it into an anchor. */
function slug(heading) {
  return heading
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .trim().toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
    .replace(/ /g, "-");
}

function anchorsOf(text) {
  const anchors = new Set();
  const seen = new Map();
  let fence = null;
  for (const line of text.split("\n")) {
    const marker = line.match(/^\s*(`{3,}|~{3,})/)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
      continue;
    }
    if (fence) continue;
    for (const [, id] of line.matchAll(/<[a-z][^>]*\s(?:id|name)=["']([^"']+)["']/gi)) anchors.add(id);
    const heading = line.match(/^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$/)?.[1];
    if (!heading) continue;
    const base = slug(heading);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    anchors.add(count ? `${base}-${count}` : base);
  }
  return anchors;
}

/** Local link targets with their line numbers; external schemes are skipped. */
function linksOf(lines) {
  const links = [];
  lines.forEach((line, index) => {
    const inline = line.matchAll(/\]\(\s*(?:<([^>]*)>|((?:[^\s()]|\([^\s()]*\))+))(?:\s+["'(][^)]*)?\s*\)/g);
    const reference = line.matchAll(/^\s*\[[^\]]+\]:\s+(?:<([^>]*)>|(\S+))/g);
    for (const match of [...inline, ...reference]) {
      const target = match[1] ?? match[2];
      if (target && !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(target)) links.push({ target, line: index + 1 });
    }
  });
  return links;
}

function decode(value) {
  try { return decodeURIComponent(value); } catch { return value; }
}

/** The repository that holds the docs, so links to code beside them can resolve. */
function repositoryRoot(root) {
  for (let dir = root; ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return dir;
    if (dirname(dir) === dir) return root;
  }
}

export function checkDocs(docsRoot) {
  const root = resolve(docsRoot);
  if (!isDir(root)) throw new Error(`documentation root not found: ${root}`);
  if (!["modules", "platform", "changes", "archive"].some((name) => isDir(join(root, name)))) {
    throw new Error(`${root} has no modules/, platform/, changes/ or archive/ directory; it does not use the living-specification layout`);
  }

  const repository = repositoryRoot(root);
  const findings = [];
  const show = (path) => relative(root, path).split(sep).join("/") || ".";
  const report = (level, check, path, message, line) =>
    findings.push({ level, check, path: show(path), ...(line ? { line } : {}), message });

  const files = markdownFiles(root);
  const texts = new Map(files.map((path) => [path, readFileSync(path, "utf8")]));
  const anchorCache = new Map();
  const anchors = (path) => {
    if (!anchorCache.has(path)) anchorCache.set(path, anchorsOf(texts.get(path) ?? readFileSync(path, "utf8")));
    return anchorCache.get(path);
  };
  const linkedFrom = new Map();

  for (const [path, text] of texts) {
    // Archived records are frozen, so their old breakage is reported without failing.
    const level = inside(join(root, "archive"), path) && basename(path) !== "README.md" ? "warning" : "error";
    const targets = new Set();
    linkedFrom.set(path, targets);
    for (const { target, line } of linksOf(withoutCode(text))) {
      const hash = target.indexOf("#");
      const file = decode((hash < 0 ? target : target.slice(0, hash)).split("?")[0]);
      const anchor = hash < 0 ? "" : decode(target.slice(hash + 1));
      if (isAbsolute(file)) { report(level, "link", path, `absolute path: ${target}`, line); continue; }
      const resolved = file ? resolve(dirname(path), file) : path;
      if (!inside(repository, resolved)) {
        report("warning", "link", path, `leaves the repository, name it as repo:path text: ${target}`, line);
        continue;
      }
      if (!existsSync(resolved)) { report(level, "link", path, `target does not exist: ${target}`, line); continue; }
      targets.add(resolved);
      if (anchor && resolved.endsWith(".md") && !anchors(resolved).has(anchor)) {
        report(level, "anchor", path, `anchor does not exist: ${target}`, line);
      }
    }
  }

  const index = join(root, "README.md");
  if (!existsSync(index)) report("error", "index", index, "documentation index is missing");
  const indexed = (indexPath, targets) => targets.some((target) => linkedFrom.get(indexPath)?.has(target));

  for (const group of ["modules", "platform"]) {
    if (!isDir(join(root, group))) continue;
    for (const entry of readdirSync(join(root, group), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = join(root, group, entry.name);
      const names = readdirSync(dir).filter((name) => name !== ".DS_Store");
      for (const name of MODULE_FILES) if (!names.includes(name)) report("error", "module", dir, `${name} is missing`);
      for (const name of names) {
        if (!MODULE_FILES.includes(name) && !TOPIC_FILE.test(name)) report("warning", "module", join(dir, name), "not a module file");
        const limit = WORD_LIMITS.find(([pattern]) => pattern.test(name))?.[1];
        const words = limit ? texts.get(join(dir, name))?.split(/\s+/).filter(Boolean).length ?? 0 : 0;
        if (words > limit) report("warning", "size", join(dir, name), `${words} words, over ${limit}: split it by topic or split the module`);
      }
      if (existsSync(index) && !indexed(index, [dir, join(dir, "README.md")])) report("error", "index", dir, "not linked from README.md");

      const ids = new Map();
      for (const name of names.filter((item) => /^requirements(?:-[a-z0-9-]+)?\.md$/.test(item)).sort()) {
        const path = join(dir, name);
        let history = false;
        withoutCode(texts.get(path)).forEach((line, offset) => {
          const id = line.match(/^#{2,6}\s+(FR-\d+)\b/)?.[1];
          if (id) {
            if (ids.has(id)) report("error", "requirement", path, `${id} is already defined in ${ids.get(id)}`, offset + 1);
            else ids.set(id, `${name}:${offset + 1}`);
          }
          if (/^\s*- \*\*/.test(line) || /^#/.test(line)) history = /^\s*- \*\*History:\*\*/.test(line);
          else if (history && /^\s+- /.test(line) && !/^\s+- (?:\d{4}-\d{2}-\d{2}|date unknown) · .+ — /.test(line)) {
            report("warning", "history", path, "expected `date · source — what changed`", offset + 1);
          }
        });
      }
    }
  }

  for (const state of ["changes", "archive"]) {
    const dir = join(root, state);
    if (!isDir(dir)) continue;
    const stateIndex = join(dir, "README.md");
    if (!existsSync(stateIndex)) { report("error", "index", stateIndex, `${state} index is missing`); continue; }
    if (existsSync(index) && !indexed(index, [dir, stateIndex])) report("error", "index", stateIndex, "not linked from README.md");
    for (const kind of RECORD_KINDS) {
      for (const path of files.filter((file) => inside(join(dir, kind), file))) {
        const parts = relative(dir, path).split(sep);
        if (parts.includes("evidence") || parts.includes("assets") || parts.at(-1) === "README.md") continue;
        if (!indexed(stateIndex, [path])) report("warning", "index", path, `not linked from ${state}/README.md`);
        if (state === "changes" && existsSync(join(root, "archive", ...parts))) {
          report("error", "lifecycle", path, "the same record exists in archive/");
        }
      }
    }
  }

  const count = (level) => findings.filter((finding) => finding.level === level).length;
  return { root, files: files.length, errors: count("error"), warnings: count("warning"), findings };
}
