#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const CODE_FILE_RE = /^(src|server|tests)\/.*\.(ts|tsx|js|mjs)$/;
const TEST_FILE_RE = /^tests\/.*\.(test|spec)\.(ts|tsx|js|mjs)$/;
const CONSTRAINTS_RE = /^CONSTRAINTS\.md$/;

const SUPPRESSIONS = /@ts-ignore|@ts-nocheck|@ts-expect-error|eslint-disable|biome-ignore|istanbul ignore|nosemgrep|gitleaks:allow/;
const STUBS = /throw new (?:Error|NotImplemented).*[Nn]ot implemented|catch\s*(?:\([^)]*\))?\s*\{\s*\}|\bTODO\b/;
const SKIPS = /\.(skip|only|todo)\s*\(|\bx(it|test|describe)\s*\(/;
const SECRETS = /\b(?:sk-[A-Za-z0-9]{20,}|AIza[A-Za-z0-9_-]{30,}|ghp_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16})\b/;
const ASSERTION_RE = /\b(expect|assert|should)\b/;
const EXCEPTION_ROW_RE = /^\| *(W|E)\d+ *\|/;

const MIN_BEFORE = /(>=|>|≥|at least|minimum|\bmin\b|no less than|not fall|not drop)\s*$/;
const MAX_BEFORE = /(<=|<|≤|at most|maximum|\bmax\b|no more than|under|below|not grow|not exceed)\s*$/;
const MIN_AFTER = /^\s*\S*\s*(?:\|\s*)?(or more|or higher|must not fall|must not drop)/;
const MAX_AFTER = /^\s*\S*\s*(?:\|\s*)?(or less|or lower|must not grow|must not exceed)/;

const normalizePath = (p) => p.replace(/\\/g, '/');
const isCodeFile = (f) => CODE_FILE_RE.test(normalizePath(f));
const isTestFile = (f) => TEST_FILE_RE.test(normalizePath(f));
const isConstraintsFile = (f) => CONSTRAINTS_RE.test(normalizePath(f));

const ruleKey = (text) => {
  const trimmed = text.trim();
  if (trimmed.startsWith('|')) {
    const cells = trimmed.split('|').map((c) => c.trim()).filter(Boolean);
    if (cells.length === 0 || cells.every((c) => /^-+$/.test(c))) return null;
    if (['Dimension', 'Metric', 'ID'].includes(cells[0])) return null;
    return cells[0];
  }
  if (/^[-*] /.test(trimmed)) return trimmed.slice(2).split(':')[0].trim();
  return null;
};

const extractThresholds = (text) => {
  const out = [];
  const re = /\d+(?:\.\d+)?/g;
  let match;
  while ((match = re.exec(text))) {
    const before = text.slice(Math.max(0, match.index - 24), match.index).toLowerCase();
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 40).toLowerCase();
    const dir = MIN_BEFORE.test(before) || MIN_AFTER.test(after)
      ? 'min'
      : MAX_BEFORE.test(before) || MAX_AFTER.test(after)
        ? 'max'
        : null;
    out.push({ n: Number(match[0]), dir });
  }
  return out;
};

export function parseUnifiedDiff(diffText) {
  const added = [];
  const removed = [];
  const deleted = [];
  const pathOf = (s) => normalizePath(s.replace(/^[ab]\//, '').replace(/\t$/, ''));
  let file = '';
  let oldFile = '';
  let inHeader = false;
  let oldLine = 0;
  let newLine = 0;

  for (const rawLine of diffText.split(/\r?\n/)) {
    if (rawLine.startsWith('diff ')) {
      inHeader = true;
    } else if (rawLine.startsWith('@@')) {
      inHeader = false;
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(rawLine);
      if (m) {
        oldLine = Number(m[1]);
        newLine = Number(m[2]);
      }
    } else if (inHeader) {
      if (rawLine.startsWith('--- ')) {
        oldFile = pathOf(rawLine.slice(4));
      } else if (rawLine.startsWith('+++ ')) {
        const nextFile = pathOf(rawLine.slice(4));
        file = nextFile === '/dev/null' ? oldFile : nextFile;
        if (nextFile === '/dev/null') deleted.push(file);
      }
    } else if (rawLine.startsWith('+')) {
      added.push({ file, line: newLine++, text: rawLine.slice(1) });
    } else if (rawLine.startsWith('-')) {
      removed.push({ file: oldFile || file, oldPath: oldFile || file, line: oldLine++, text: rawLine.slice(1) });
    } else if (rawLine.startsWith(' ')) {
      oldLine++;
      newLine++;
    }
  }

  return { added, removed, deleted };
}

export function scanDiff({ added = [], removed = [], deleted = [] }) {
  const findings = [];
  const flag = (rule, where) => findings.push({ rule, where });
  const at = (entry) => `${entry.file}:${entry.line}`;
  const atBase = (entry) => `${entry.oldPath ?? entry.file}:${entry.line} (removed)`;

  for (const entry of added) {
    const file = normalizePath(entry.file);
    const { text } = entry;
    if (isCodeFile(file)) {
      if (SUPPRESSIONS.test(text)) flag('silenced-checker', at(entry));
      if (STUBS.test(text)) flag('unfinished-work', at(entry));
      if (SECRETS.test(text)) flag('possible-secret', at(entry));
      if (isTestFile(file) && SKIPS.test(text)) flag('test-made-easier', at(entry));
    }
    if (isConstraintsFile(file) && EXCEPTION_ROW_RE.test(text.trim())) {
      flag('new-exception', at(entry));
    }
  }

  const deletedSet = new Set(deleted.map(normalizePath));
  for (const f of deletedSet) {
    if (isTestFile(f)) flag('test-deleted', `${f} (file deleted)`);
  }

  const removedAssertionsByFile = new Map();
  const addedAssertionsByFile = new Map();
  for (const entry of removed) {
    const file = normalizePath(entry.file);
    if (isTestFile(file) && !deletedSet.has(file) && ASSERTION_RE.test(entry.text)) {
      const list = removedAssertionsByFile.get(file) ?? [];
      list.push(entry);
      removedAssertionsByFile.set(file, list);
    }
  }
  for (const entry of added) {
    const file = normalizePath(entry.file);
    if (isTestFile(file) && ASSERTION_RE.test(entry.text)) {
      addedAssertionsByFile.set(file, (addedAssertionsByFile.get(file) ?? 0) + 1);
    }
  }
  for (const [file, removedList] of removedAssertionsByFile) {
    const netRemoved = removedList.length - (addedAssertionsByFile.get(file) ?? 0);
    if (netRemoved > 0) {
      for (const entry of removedList.slice(0, netRemoved)) {
        flag('assertion-removed', atBase(entry));
      }
    }
  }

  const removedRules = removed.filter((entry) => isConstraintsFile(entry.file) && ruleKey(entry.text) !== null);
  const addedRules = added.filter((entry) => isConstraintsFile(entry.file) && ruleKey(entry.text) !== null);
  for (const r of removedRules) {
    const key = ruleKey(r.text);
    const a = addedRules.find((x) => ruleKey(x.text) === key);
    if (!a) {
      if (!EXCEPTION_ROW_RE.test(r.text.trim())) flag('rule-removed', atBase(r));
      continue;
    }
    const before = extractThresholds(r.text);
    const after = extractThresholds(a.text);
    let verdict = null;
    for (const dir of ['min', 'max', null]) {
      const was = before.filter((x) => x.dir === dir);
      const now = after.filter((x) => x.dir === dir);
      was.forEach((b, i) => {
        if (verdict) return;
        const n = now[i];
        if (!n) verdict = 'threshold-removed';
        else if (n.n === b.n) return;
        else if (dir === 'min' ? n.n < b.n : dir === 'max' ? n.n > b.n : true) {
          verdict = dir ? 'threshold-loosened' : 'threshold-changed';
        }
      });
    }
    if (verdict) flag(verdict, `${atBase(r)} -> ${at(a)}`);
  }

  return findings;
}

function runCli() {
  const baseIdx = process.argv.indexOf('--base');
  const base = baseIdx > -1 ? process.argv[baseIdx + 1] : 'HEAD';
  if (!base) {
    console.error('floor-guard: missing value for --base');
    process.exit(2);
  }

  const git = (args) => {
    try {
      return execFileSync('git', args, {
        encoding: 'utf8',
        maxBuffer: 20 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      return null;
    }
  };
  const bail = (msg) => {
    console.error(`floor-guard: ${msg}`);
    process.exit(2);
  };

  const top = git(['rev-parse', '--show-toplevel'])?.trim();
  if (!top) bail('not inside a git work tree');
  process.chdir(top);

  const mergeBase = git(['merge-base', base, 'HEAD'])?.trim();
  if (!mergeBase) bail(`no merge base against ${base}`);

  const tracked = git(['diff', '--unified=0', mergeBase, '--']);
  if (tracked === null) bail(`could not diff against ${mergeBase}`);

  const untrackedRaw = git(['ls-files', '--others', '--exclude-standard']);
  if (untrackedRaw === null) bail('could not list untracked files');

  const parsed = parseUnifiedDiff(tracked);
  for (const rawFile of untrackedRaw.split(/\r?\n/).filter(Boolean)) {
    const file = normalizePath(rawFile);
    if (!isCodeFile(file) && !isConstraintsFile(file)) continue;
    const content = fs.readFileSync(file, 'utf8');
    const lines = content.split(/\r?\n/);
    lines.forEach((text, index) => {
      parsed.added.push({ file, line: index + 1, text });
    });
  }

  const findings = scanDiff(parsed);
  if (findings.length === 0) {
    console.log('floor-guard: clean');
    process.exit(0);
  }

  console.error(`floor-guard: ${findings.length} floor violation(s):`);
  for (const finding of findings) {
    console.error(`  [${finding.rule}] ${finding.where}`);
  }
  console.error('\nEach is a move that lowers the bar. Fix the code, or route it through a tracked exception.');
  process.exit(1);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) runCli();
