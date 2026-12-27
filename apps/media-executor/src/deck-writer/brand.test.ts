import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { DEFAULT_BRAND, loadBrand } from './brand.ts';
import { pngOf } from '../testing/png.ts';

const folder = await mkdtemp(join(tmpdir(), 'brand-test-'));
after(() => rm(folder, { recursive: true, force: true }));

const COLORS = { background: '#101820', text: '#FFFFFF', accent: '#00aaff', muted: '#99AABB' };

let brandCount = 0;
async function load(brand: unknown) {
  brandCount += 1;
  const path = join(folder, `brand-${brandCount}.json`);
  await writeFile(path, typeof brand === 'string' ? brand : JSON.stringify(brand));
  return loadBrand(path);
}

async function assertRefused(brand: unknown, code: string, message: RegExp): Promise<void> {
  const loaded = await load(brand);
  assert.equal(loaded.status, 'refused', JSON.stringify(loaded).slice(0, 300));
  if (loaded.status === 'refused') {
    assert.equal(loaded.issues[0]?.code, code);
    assert.match(loaded.issues[0]?.message ?? '', message);
  }
}

test('a brand is read, with the default font when it names none', async () => {
  const loaded = await load({ name: 'Acme', colors: COLORS });
  assert.equal(loaded.status, 'loaded');
  assert.deepEqual(loaded.status === 'loaded' && loaded.brand, { name: 'Acme', colors: COLORS, fontFamily: 'Liberation Sans', logo: null });
  assert.equal(DEFAULT_BRAND.fontFamily, 'Liberation Sans');
});

test('the default font is one that LibreOffice has on this machine', () => {
  const families = execFileSync('fc-list', ['--format', '%{family}\n'], { encoding: 'utf8' }).split('\n');
  assert.ok(families.includes(DEFAULT_BRAND.fontFamily));
});

test('a logo is read from beside the brand file, with its size', async () => {
  await mkdir(join(folder, 'art'));
  await writeFile(join(folder, 'art', 'logo.png'), pngOf(60, 20));
  const loaded = await load({ name: 'Acme', colors: COLORS, logo: 'art/logo.png' });
  assert.ok(loaded.status === 'loaded' && loaded.brand.logo !== null);
  assert.deepEqual(loaded.brand.logo, { png: pngOf(60, 20), widthPx: 60, heightPx: 20 });
});

test('colours that are not #RRGGBB, unknown fields and unmeasured fonts are refused', async () => {
  for (const accent of ['red', '#fff', '#12345G', '#1234567', '12345678', '#123456"/>']) {
    await assertRefused({ name: 'A', colors: { ...COLORS, accent } }, 'invalid_brand', /colors\.accent: must be a colour written as #RRGGBB/);
  }
  await assertRefused({ name: 'A', colors: COLORS, '\u001b[31m': 1 }, 'invalid_brand', /unknown field "\\u001b\[31m"/);
  await assertRefused({ name: 'A', colors: COLORS, font_family: 'Papyrus\u001b' }, 'unsupported_font', /"Papyrus\\u001b" is not one of .*Liberation Sans/);
  await assertRefused('{', 'invalid_brand', /not valid JSON/);
  await assertRefused(' '.repeat(200_000), 'invalid_brand', /larger than/);
});

test('colours that cannot be read on the background are refused', async () => {
  for (const name of ['text', 'accent', 'muted'] as const) {
    const colors = { ...COLORS, [name]: COLORS.background };
    await assertRefused({ name: 'A', colors }, 'low_contrast', new RegExp(`^The brand's ${name} colour #101820 cannot be read on its background #101820: the contrast is 1\\.0, and at least 3 is needed\\.$`));
  }
  // Grey on white: #959595 has a contrast of 2.98 and #949494 of 3.03.
  const greyOnWhite = (text: string) => ({ name: 'A', colors: { background: '#ffffff', text, accent: '#000000', muted: '#000000' } });
  await assertRefused(greyOnWhite('#959595'), 'low_contrast', /the contrast is 2\.9,/);
  assert.equal((await load(greyOnWhite('#949494'))).status, 'loaded');
});

test('a logo outside the brand folder, or reached through a symlink, is refused', async () => {
  const outside = await mkdtemp(join(tmpdir(), 'brand-outside-'));
  await writeFile(join(outside, 'secret.png'), pngOf(8, 8));
  await symlink(join(outside, 'secret.png'), join(folder, 'link.png'));
  await symlink(outside, join(folder, 'linked-folder'));
  try {
    for (const logo of ['../x.png', '/etc/hostname', 'a\\b.png', join(outside, 'secret.png')]) {
      await assertRefused({ name: 'A', colors: COLORS, logo }, 'unsafe_logo_path', /must be a relative path/);
    }
    for (const logo of ['link.png', 'linked-folder/secret.png']) {
      await assertRefused({ name: 'A', colors: COLORS, logo }, 'unsafe_logo_path', /symbolic link/);
    }
  } finally {
    await rm(outside, { recursive: true, force: true });
  }
});

test('a logo that is missing, a folder, too large or not a PNG is refused', async () => {
  const whole = pngOf(8, 8);
  const damaged = whole.slice();
  damaged[45] = (damaged[45] as number) ^ 0xff;
  await writeFile(join(folder, 'text.png'), 'not a picture');
  await writeFile(join(folder, 'cut.png'), whole.subarray(0, whole.length - 6));
  await writeFile(join(folder, 'damaged.png'), damaged);
  await writeFile(join(folder, 'trailing.png'), Buffer.concat([whole, Buffer.from('<script>')]));
  await writeFile(join(folder, 'wide.png'), pngOf(5000, 1));
  await writeFile(join(folder, 'heavy.png'), new Uint8Array(1_000_001));
  await mkdir(join(folder, 'folder.png'));
  const logoOf = (logo: string) => ({ name: 'A', colors: COLORS, logo });
  await assertRefused(logoOf('missing.png'), 'logo_unreadable', /ENOENT/);
  await assertRefused(logoOf('folder.png'), 'logo_unreadable', /not an ordinary file/);
  await assertRefused(logoOf('heavy.png'), 'logo_unreadable', /larger than 1 MB/);
  for (const name of ['text.png', 'cut.png', 'damaged.png', 'trailing.png']) {
    await assertRefused(logoOf(name), 'logo_not_png', /is not a complete PNG picture/);
  }
  await assertRefused(logoOf('wide.png'), 'logo_not_png', /at most 4000 pixels/);
});

test('a brand file that is missing is refused with its path and the reason', async () => {
  const loaded = await loadBrand(join(folder, 'nowhere.json'));
  assert.equal(loaded.status === 'refused' && loaded.issues[0]?.code, 'brand_unreadable');
});
