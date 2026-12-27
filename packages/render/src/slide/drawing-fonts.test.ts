import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { DRAWING_FONT_FOLDER } from './drawing-fonts.ts';
import { measuredFaces } from './text-fit.ts';

test('every measured face has its font file here, byte for byte the one that was measured', async () => {
  const faces = measuredFaces();
  assert.equal(faces.length, 7);
  for (const face of faces) {
    const bytes = await readFile(join(DRAWING_FONT_FOLDER, face.fileName));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), face.fileSha256, face.fileName);
  }
});

test('every font family has its licence and copyright notice here', async () => {
  const licences = [
    ['OFL.txt', /The Inter Project Authors/],
    ['OFL-Liberation.txt', /Google Corporation[^]*Red Hat, Inc\. with Reserved Font Name Liberation/],
    ['OFL-Carlito.txt', /Lukasz Dziedzic with Reserved Font Name "Carlito"/],
  ] as const;
  for (const [fileName, notice] of licences) {
    const text = await readFile(join(DRAWING_FONT_FOLDER, fileName), 'utf8');
    assert.match(text, notice);
    assert.match(text, /SIL OPEN FONT LICENSE Version 1\.1/);
  }
});
