// Finds the few lines of a project's settings files that explain it: the description in a
// manifest, and the services in a Compose file. Lines are copied, never the values computed from
// them. Nothing else of these files is taken, because settings can hold passwords.
import { splitLines } from './markdown-blocks.ts';
import type { LineSpan } from './opening-comment.ts';

function lineSpan(lines: string[], first: number, end: number): LineSpan {
  return { text: lines.slice(first, end).join('\n'), firstLine: first + 1, lastLine: end };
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
  // The same key can stand deeper in the file, so the line has to hold the same words too.
  const written = JSON.stringify(description);
  const index = lines.findIndex((line) => /^\s*"description"\s*:/.test(line) && line.includes(written));
  return index === -1 ? null : lineSpan(lines, index, index + 1);
}

const TOML_PROJECT_TABLES = new Set(['[project]', '[package]', '[tool.poetry]']);

function describeTomlManifest(text: string): LineSpan | null {
  const lines = splitLines(text);
  let table = '';
  for (const [index, line] of lines.entries()) {
    if (line.trimStart().startsWith('[')) {
      table = line.trim();
    }
    const hasDescription = /^\s*description\s*=\s*(["']).*\S.*\1\s*(?:#.*)?$/.test(line.slice(0, 1_000));
    if (hasDescription && TOML_PROJECT_TABLES.has(table)) {
      return lineSpan(lines, index, index + 1);
    }
  }
  return null;
}

export function readManifestDescription(path: string, text: string): LineSpan | null {
  return path.toLowerCase().endsWith('.json') ? describeJsonManifest(text) : describeTomlManifest(text);
}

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
      const isNamedNext = /^\s*(?:image|build):\s*\S/.test(lines[index + 1] ?? '');
      services.push(lineSpan(lines, index, isNamedNext ? index + 2 : index + 1));
    }
  }
  return services;
}
