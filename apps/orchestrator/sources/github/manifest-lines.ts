// Finds the few lines of a project's settings files that explain it: the description in a
// manifest, and the services in a Compose file. Lines are copied, never the values computed from
// them. Nothing else of these files is taken, because settings can hold passwords.
import { splitLines } from './markdown-blocks.ts';
import type { LineSpan } from './opening-comment.ts';

function lineSpan(lines: string[], first: number, end: number): LineSpan {
  return { text: lines.slice(first, end).join('\n'), firstLine: first + 1, lastLine: end };
}

// The same key can stand deeper in the file, and other settings can share its line. Only a line
// that holds this description and nothing else is copied.
function holdsOnlyDescription(line: string, description: string): boolean {
  if (!line.trimStart().startsWith('"description"')) {
    return false;
  }
  try {
    const setting = JSON.parse(`{${line.trim().replace(/,$/, '')}}`) as Record<string, unknown>;
    return Object.keys(setting).length === 1 && setting.description === description;
  } catch {
    return false;
  }
}

function describeJsonManifest(text: string): LineSpan | null {
  let description: unknown;
  try {
    const manifest: unknown = JSON.parse(text.replace(/^\uFEFF/, ''));
    description = typeof manifest === 'object' && manifest !== null && 'description' in manifest ? manifest.description : null;
  } catch {
    return null;
  }
  if (typeof description !== 'string' || description.trim() === '') {
    return null;
  }
  const lines = splitLines(text);
  const index = lines.findIndex((line) => holdsOnlyDescription(line, description));
  return index === -1 ? null : lineSpan(lines, index, index + 1);
}

// One string in quotes and nothing after it. No part of it can match the same text in two ways,
// so that a line made for it cannot make it slow.
const TOML_DESCRIPTION = /^[ \t]*description[ \t]*=[ \t]*(?:"((?:[^"\\]|\\.)*)"|'([^']*)')$/;

const TOML_PROJECT_TABLES = new Set(['[project]', '[package]', '[tool.poetry]']);

function describeTomlManifest(text: string): LineSpan | null {
  const lines = splitLines(text);
  let table = '';
  for (const [index, line] of lines.entries()) {
    if (line.trimStart().startsWith('[')) {
      table = line.trim();
    }
    const found = TOML_PROJECT_TABLES.has(table) ? TOML_DESCRIPTION.exec(line.trimEnd()) : null;
    const description = found?.[1] ?? found?.[2] ?? '';
    if (description.trim() !== '') {
      return lineSpan(lines, index, index + 1);
    }
  }
  return null;
}

export function readManifestDescription(path: string, text: string): LineSpan | null {
  return path.toLowerCase().endsWith('.json') ? describeJsonManifest(text) : describeTomlManifest(text);
}

// A plain image name or folder. Anything else, such as a build with arguments or an address with
// a user name in it, can hold a password and is not copied.
const PLAIN_IMAGE_OR_BUILD = /^\s*(?:image:\s*["']?[\w./:$\{}-]+(?:@sha256:[0-9a-f]+)?["']?|build:\s*["']?[\w./-]+["']?)\s*$/;

// The programs that run together, each with the lines that name it and its image or build.
export function readComposeServices(text: string): LineSpan[] {
  const lines = splitLines(text);
  const start = lines.findIndex((line) => /^services:\s*(?:#.*)?$/.test(line));
  if (start === -1) {
    return [];
  }
  const services: LineSpan[] = [];
  let serviceIndent: number | null = null;
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (line.trim() === '' || line.trimStart().startsWith('#')) {
      continue;
    }
    const indent = line.length - line.trimStart().length;
    if (indent === 0) {
      break;
    }
    serviceIndent ??= indent;
    if (indent === serviceIndent && /^\s*[\w.-]+:\s*(?:#.*)?$/.test(line)) {
      // Only when it is the very next line, so that no other setting is copied with it.
      const isNamedNext = PLAIN_IMAGE_OR_BUILD.test(lines[index + 1] ?? '') && !lines[index + 1]?.includes('//');
      services.push(lineSpan(lines, index, isNamedNext ? index + 2 : index + 1));
    }
  }
  return services;
}
