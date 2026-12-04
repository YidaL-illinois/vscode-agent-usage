import { deepEqual, equal, match, notEqual, ok } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { inflateSync } from 'node:zlib';

const root = resolve(__dirname, '../..');
const fontPath = 'images/battery-icons.woff';
const generator = 'scripts/generate-battery-icons.mjs';
const levels = Array.from({ length: 101 }, (_, level) => [`ab-battery-${level}`, 0xE000 + level] as const);
const agents = [['ab-agent-codex', 0xE100], ['ab-agent-claude', 0xE101], ['ab-agent-grok', 0xE102]] as const;

test('registers exactly 101 continuous battery icons and three localized agent icons', () => {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const icons = manifest.contributes.icons;
  deepEqual(Object.keys(icons).sort(), [...levels, ...agents].map(([name]) => name).sort());
  for (const [name, point] of [...levels, ...agents]) {
    deepEqual(icons[name].default, {
      fontPath: './images/battery-icons.woff',
      fontCharacter: '\\' + point.toString(16).toUpperCase(),
    });
    equal(icons[name].description, `%icon.${name}%`);
  }
  for (const file of ['package.nls.json', 'package.nls.zh-cn.json']) {
    const strings = JSON.parse(readFileSync(join(root, file), 'utf8'));
    for (const [name] of [...levels, ...agents]) ok(strings[`icon.${name}`]);
  }
});

test('clean generation reproduces the WOFF and --check fails on differences without writing', t => {
  const scratch = mkdtempSync(join(tmpdir(), 'agent-battery-icons-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  mkdirSync(join(scratch, 'scripts'));
  for (const file of [generator, 'package.json', 'package.nls.json', 'package.nls.zh-cn.json', 'assets']) {
    cpSync(join(root, file), join(scratch, file), { recursive: true });
  }
  symlinkSync(join(root, 'node_modules'), join(scratch, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');

  const run = (...args: string[]) => spawnSync(process.execPath, [generator, ...args], { cwd: scratch, encoding: 'utf8' });
  const assertSuccess = (...args: string[]) => {
    const result = run(...args);
    equal(result.status, 0, result.stderr);
  };
  assertSuccess();
  const first = readFileSync(join(scratch, fontPath));
  deepEqual(first, readFileSync(join(root, fontPath)));
  assertSuccess();
  deepEqual(readFileSync(join(scratch, fontPath)), first);
  assertSuccess('--check');

  const changedFont = Buffer.from(first);
  changedFont[changedFont.length - 1] ^= 1;
  writeFileSync(join(scratch, fontPath), changedFont);
  const manifestPath = join(scratch, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  delete manifest.contributes.icons['ab-agent-grok'];
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  const svgPath = join(scratch, 'images/battery-icons/ab-battery-98.svg');
  writeFileSync(svgPath, 'changed');

  const failed = run('--check');
  equal(failed.status, 1);
  match(failed.stderr, /images\/battery-icons\.woff/);
  match(failed.stderr, /images\/battery-icons\/ab-battery-98\.svg/);
  match(failed.stderr, /package\.json/);
  deepEqual(readFileSync(join(scratch, fontPath)), changedFont);
  equal(readFileSync(svgPath, 'utf8'), 'changed');
  equal(readFileSync(manifestPath, 'utf8').includes('ab-agent-grok'), false);
});

// Read the generated WOFF directly. These glyphs contain simple, on-curve line contours.
function woffTables(font: Buffer): Map<string, Buffer> {
  equal(font.toString('ascii', 0, 4), 'wOFF');
  const tables = new Map<string, Buffer>();
  for (let index = 0; index < font.readUInt16BE(12); index++) {
    const entry = 44 + index * 20;
    const name = font.toString('ascii', entry, entry + 4);
    const offset = font.readUInt32BE(entry + 4);
    const compressedSize = font.readUInt32BE(entry + 8);
    const size = font.readUInt32BE(entry + 12);
    const bytes = font.subarray(offset, offset + compressedSize);
    tables.set(name, compressedSize === size ? bytes : inflateSync(bytes));
  }
  return tables;
}

function cmapGlyphs(cmap: Buffer): Map<number, number> {
  for (let index = 0; index < cmap.readUInt16BE(2); index++) {
    const start = cmap.readUInt32BE(8 + index * 8);
    if (cmap.readUInt16BE(start) !== 12) continue;
    const glyphs = new Map<number, number>();
    const groups = cmap.readUInt32BE(start + 12);
    for (let group = 0; group < groups; group++) {
      const offset = start + 16 + group * 12;
      const first = cmap.readUInt32BE(offset);
      const last = cmap.readUInt32BE(offset + 4);
      const glyph = cmap.readUInt32BE(offset + 8);
      for (let code = first; code <= last; code++) glyphs.set(code, glyph + code - first);
    }
    return glyphs;
  }
  throw new Error('Expected a Unicode format 12 cmap');
}

type Point = [number, number];

function readContours(glyph: Buffer): Point[][] {
  const contourCount = glyph.readInt16BE(0);
  ok(contourCount > 0);
  const ends = Array.from({ length: contourCount }, (_, i) => glyph.readUInt16BE(10 + i * 2) + 1);
  const pointCount = ends.at(-1)!;
  const instructions = 10 + contourCount * 2;
  let offset = instructions + 2 + glyph.readUInt16BE(instructions);
  const flags: number[] = [];
  while (flags.length < pointCount) {
    const flag = glyph[offset++];
    const repeats = flag & 8 ? glyph[offset++] : 0;
    for (let i = 0; i <= repeats; i++) flags.push(flag);
  }
  const coordinates = (short: number, sameOrPositive: number) => {
    let value = 0;
    return flags.map(flag => {
      ok(flag & 1, 'expected a point on the outline');
      if (flag & short) value += (flag & sameOrPositive ? 1 : -1) * glyph[offset++];
      else if (!(flag & sameOrPositive)) {
        value += glyph.readInt16BE(offset);
        offset += 2;
      }
      return value;
    });
  };
  const x = coordinates(2, 16);
  const y = coordinates(4, 32);
  const points = x.map((value, i): Point => [value, y[i]]);
  return ends.map((end, i) => points.slice(i === 0 ? 0 : ends[i - 1], end));
}

function windingNumber(contours: Point[][], [x, y]: Point): number {
  let winding = 0;
  for (const points of contours) {
    for (let i = 0; i < points.length; i++) {
      const [ax, ay] = points[i];
      const [bx, by] = points[(i + 1) % points.length];
      const cross = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
      if (ay <= y && by > y && cross > 0) winding++;
      if (by <= y && ay > y && cross < 0) winding--;
    }
  }
  return winding;
}

test('WOFF agent outlines match the battery height and Grok ring preserves the cutout', t => {
  const tables = woffTables(readFileSync(join(root, fontPath)));
  const glyphs = cmapGlyphs(tables.get('cmap')!);
  deepEqual([...glyphs.keys()], [...levels, ...agents].map(([, code]) => code));
  equal(new Set(glyphs.values()).size, 104);

  const loca = tables.get('loca')!;
  const glyf = tables.get('glyf')!;
  const shortLoca = tables.get('head')!.readInt16BE(50) === 0;
  const location = (id: number) => shortLoca ? loca.readUInt16BE(id * 2) * 2 : loca.readUInt32BE(id * 4);
  const contours = (code: number) => {
    const id = glyphs.get(code)!;
    return readContours(glyf.subarray(location(id), location(id + 1)));
  };
  const bounds = (outline: Point[][]) => {
    const x = outline.flat().map(point => point[0]);
    const y = outline.flat().map(point => point[1]);
    return { left: Math.min(...x), right: Math.max(...x), bottom: Math.min(...y), top: Math.max(...y) };
  };
  const battery = bounds(contours(0xE000));
  const margin = tables.get('head')!.readUInt16BE(18) / 16;
  const hmtx = tables.get('hmtx')!;
  const longMetrics = tables.get('hhea')!.readUInt16BE(34);
  for (const [name, code] of agents) {
    const { left, right, bottom, top } = bounds(contours(code));
    const advance = hmtx.readUInt16BE(4 * Math.min(glyphs.get(code)!, longMetrics - 1));
    ok(Math.abs(top - bottom - (battery.top - battery.bottom)) <= 1, name);
    ok(Math.abs(top + bottom - (battery.top + battery.bottom)) <= 1, name);
    ok(Math.abs(left - margin) <= 1 && Math.abs(advance - right - margin) <= 1, name);
  }

  const grok = contours(0xE102);
  const center = windingNumber(grok, [400, 320]);
  const ring = windingNumber(grok, [225, 320]);
  t.diagnostic(`Grok winding numbers: center (400, 320) = ${center}; ring (225, 320) = ${ring}`);
  equal(center, 0);
  notEqual(ring, 0);
});
