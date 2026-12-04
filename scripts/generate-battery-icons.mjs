import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { pipeline } from 'node:stream/promises';
import polygon from 'polygon-clipping';
import svg2ttf from 'svg2ttf';
import SVGIcons2SVGFontStream from 'svgicons2svgfont';
import ttf2woff from 'ttf2woff';

// Reuse the SVG parser from the pinned SVG font tool, resolving it from that tool's package.
const require = createRequire(import.meta.url);
const { SVGPathData } = createRequire(require.resolve('svgicons2svgfont'))('svg-pathdata');
const levels = Array.from({ length: 101 }, (_, level) => level);
const agents = [['codex', 'Codex'], ['claude', 'Claude'], ['grok', 'Grok']];
const fontHeight = 1024;
const advanceWidth = 1600;
const batteryTop = 128;
const batteryHeight = 768;
const root = new URL('../', import.meta.url);
const svgDirectory = 'images/battery-icons/';

function rectangle(x, y, width, height) {
  return [[[x, y], [x + width, y], [x + width, y + height], [x, y + height], [x, y]]];
}

function roundedRectangle(x, y, width, height, radius) {
  const centers = [
    [x + width - radius, y + radius],
    [x + width - radius, y + height - radius],
    [x + radius, y + height - radius],
    [x + radius, y + radius],
  ];
  const points = centers.flatMap(([cx, cy], corner) => Array.from({ length: 6 }, (_, step) => {
    const angle = (corner - 1 + step / 5) * Math.PI / 2;
    return [Math.round(cx + radius * Math.cos(angle)), Math.round(cy + radius * Math.sin(angle))];
  }));
  return [[...points, points[0]]];
}

const caseShape = polygon.union(
  roundedRectangle(32, batteryTop, 1400, batteryHeight, 164),
  roundedRectangle(1384, 362, 184, 300, 55),
);
const inside = { x: 116, y: 212, width: 1232, height: 600, radius: 80 };
const cavity = roundedRectangle(inside.x, inside.y, inside.width, inside.height, inside.radius);
const outline = polygon.difference(caseShape, cavity);

// Seven-segment numerals, ordered clockwise from the top, then the middle bar.
const digitSegments = ['abcdef', '', 'abdeg', 'abcdg', 'bcfg', 'acdfg', 'acdefg', 'abc', 'abcdefg', 'abcdfg'];
const digitWidth = 288;
const digitHeight = 512;
const digitGap = 104;
const stroke = 88;

function drawDigit(digit, x, y) {
  const right = x + digitWidth - stroke;
  const middle = y + (digitHeight - stroke) / 2;
  const bottom = y + digitHeight - stroke;
  if (digit === '1') {
    return [
      rectangle(x + 100, y, stroke, digitHeight),
      rectangle(x + 32, y + 46, 68, stroke),
      rectangle(x + 22, bottom, digitWidth - 44, stroke),
    ];
  }
  const segments = {
    a: rectangle(x, y, digitWidth, stroke),
    b: rectangle(right, y, stroke, digitHeight / 2),
    c: rectangle(right, y + digitHeight / 2, stroke, digitHeight / 2),
    d: rectangle(x, bottom, digitWidth, stroke),
    e: rectangle(x, y + digitHeight / 2, stroke, digitHeight / 2),
    f: rectangle(x, y, stroke, digitHeight / 2),
    g: rectangle(x, middle, digitWidth, stroke),
  };
  return Array.from(digitSegments[Number(digit)], (segment) => segments[segment]);
}

function batteryShape(level) {
  if (level === 100) return caseShape;

  const digits = String(level);
  const width = digits.length * digitWidth + (digits.length - 1) * digitGap;
  const x = inside.x + (inside.width - width) / 2;
  const y = inside.y + (inside.height - digitHeight) / 2;
  const number = polygon.union(...Array.from(digits, (digit, index) =>
    drawDigit(digit, x + index * (digitWidth + digitGap), y)).flat());
  const fill = level === 0 ? [] : polygon.intersection(cavity,
    rectangle(inside.x, inside.y, inside.width * level / 100, inside.height));

  // XOR removes numerals where the battery is filled and adds them elsewhere.
  return polygon.union(outline, polygon.xor(fill, number));
}

function polygonPath(shape) {
  // The polygon rings keep opposite winding for holes so the same path works in a font.
  return shape.flatMap((rings) => rings.map((ring) =>
    `M${ring.slice(0, -1).map(([x, y]) => `${Number(x.toFixed(2))},${Number(y.toFixed(2))}`).join('L')}Z`,
  )).join(' ');
}

function glyph(name, codepoint, width, path, description) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${fontHeight}" viewBox="0 0 ${width} ${fontHeight}">\n  <path d="${path}"/>\n</svg>\n`;
  return { name, codepoint, svg, description };
}

function midpoint([ax, ay], [bx, by]) {
  return [(ax + bx) / 2, (ay + by) / 2];
}

function distanceToSegment([x, y], [ax, ay], [bx, by]) {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  if (!lengthSquared) return Math.hypot(x - ax, y - ay);
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / lengthSquared));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
}

function flattenCubic(start, first, second, end, tolerance, points) {
  if (Math.max(distanceToSegment(first, start, end), distanceToSegment(second, start, end)) <= tolerance) {
    points.push(end);
    return;
  }
  const a = midpoint(start, first);
  const b = midpoint(first, second);
  const c = midpoint(second, end);
  const left = midpoint(a, b);
  const right = midpoint(b, c);
  const middle = midpoint(left, right);
  flattenCubic(start, a, left, middle, tolerance, points);
  flattenCubic(middle, right, c, end, tolerance, points);
}

function flattenContours(path, tolerance) {
  const contours = [];
  let points;
  for (const command of path.commands) {
    const end = [command.x, command.y];
    switch (command.type) {
      case SVGPathData.MOVE_TO:
        points = [end];
        contours.push(points);
        break;
      case SVGPathData.LINE_TO:
        points.push(end);
        break;
      case SVGPathData.CURVE_TO:
        flattenCubic(points.at(-1), [command.x1, command.y1], [command.x2, command.y2], end, tolerance, points);
        break;
      default:
        throw new Error(`Unexpected SVG path command ${command.type}`);
    }
  }
  // SVG fill closes open contours implicitly.
  return contours.map(ring => [...ring, ring[0]]);
}

async function agentGlyph([id, displayName], index) {
  const svg = await readFile(new URL(`assets/agent-icons/${id}.svg`, root), 'utf8');
  const paths = [...svg.matchAll(/<path\b[^>]*\bd="([^"]+)"[^>]*>/g)];
  const viewBox = svg.match(/\bviewBox="([^"]+)"/)?.[1].split(/\s+/).map(Number);
  if (paths.length !== 1 || viewBox?.length !== 4 || viewBox.some(value => !Number.isFinite(value)) || viewBox[3] <= 0) {
    throw new Error(`Expected one path and a valid viewBox for ${id}`);
  }
  const [x, y, , height] = viewBox;
  const path = new SVGPathData(paths[0][1]).toAbs().normalizeST().normalizeHVZ().aToC().qtToC()
    .translate(-x, -y).scale(fontHeight / height, fontHeight / height);
  // Flatten well below the 0.02 em tolerance before applying the fill rule and fitting the outline.
  const contours = flattenContours(path, 0.25);
  const outline = /\bfill-rule="evenodd"/.test(svg) ? polygon.xor(...contours.map(ring => [ring])) : [contours];
  const xs = outline.flat(1).flatMap(ring => ring.map(([x]) => x));
  const ys = outline.flat(1).flatMap(ring => ring.map(([, y]) => y));
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const scale = batteryHeight / (Math.max(...ys) - minY);
  const margin = fontHeight / 16;
  const width = Math.round((Math.max(...xs) - minX) * scale + 2 * margin);
  const shape = outline.map(rings => rings.map(ring => ring.map(([x, y]) =>
    [(x - minX) * scale + margin, (y - minY) * scale + batteryTop])));
  return glyph(`ab-agent-${id}`, 0xE100 + index, width, polygonPath(shape), {
    en: `${displayName} logo`, zh: `${displayName} 标志`,
  });
}

async function generate() {
  const glyphs = levels.map(level => glyph(`ab-battery-${level}`, 0xE000 + level, advanceWidth,
    polygonPath(batteryShape(level)), {
      en: level === 100 ? 'Full battery' : `Battery at ${level}%`,
      zh: level === 100 ? '满电电池' : `电量为 ${level}% 的电池`,
    }));
  glyphs.push(...await Promise.all(agents.map(agentGlyph)));
  const streams = Readable.from(glyphs.map(({ name, codepoint, svg }) =>
    Object.assign(Readable.from([Buffer.from(svg)]), { metadata: { name, unicode: [String.fromCodePoint(codepoint)] } }),
  ));
  const svgFont = await pipeline(streams, new SVGIcons2SVGFontStream({
    fontName: 'Agent Battery', fontId: 'AgentBattery', fontHeight, descent: 192,
  }), text);
  const woff = ttf2woff(svg2ttf(svgFont, { ts: 0 }).buffer);
  const outputs = new Map(glyphs.map(({ name, svg }) => [`${svgDirectory}${name}.svg`, Buffer.from(svg)]));
  outputs.set('images/battery-icons.woff', Buffer.from(woff));

  const manifest = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
  manifest.contributes.icons = Object.fromEntries(glyphs.map(({ name, codepoint }) => [name, {
    description: `%icon.${name}%`,
    default: { fontPath: './images/battery-icons.woff', fontCharacter: `\\${codepoint.toString(16).toUpperCase()}` },
  }]));
  outputs.set('package.json', jsonBuffer(manifest));

  for (const [locale, suffix] of [['en', ''], ['zh', '.zh-cn']]) {
    const file = `package.nls${suffix}.json`;
    const messages = JSON.parse(await readFile(new URL(file, root), 'utf8'));
    for (const key of Object.keys(messages)) {
      if (key.startsWith('icon.ab-')) delete messages[key];
    }
    for (const { name, description } of glyphs) messages[`icon.${name}`] = description[locale];
    outputs.set(file, jsonBuffer(messages));
  }
  return outputs;
}

function jsonBuffer(value) {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
}

const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== '--check')) throw new Error('Usage: npm run icons -- [--check]');
const outputs = await generate();
if (args[0] === '--check') {
  const names = await readdir(new URL(svgDirectory, root)).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const mismatches = names.filter(name => name.endsWith('.svg') && !outputs.has(svgDirectory + name))
    .map(name => svgDirectory + name);
  for (const [file, expected] of outputs) {
    const actual = await readFile(new URL(file, root)).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (!actual?.equals(expected)) mismatches.push(file);
  }
  if (mismatches.length) {
    console.error(`Icon outputs differ:\n${mismatches.join('\n')}`);
    process.exitCode = 1;
  } else {
    console.log('Verified 104 glyphs, font bytes, manifest and localized descriptions.');
  }
} else {
  await mkdir(new URL(svgDirectory, root), { recursive: true });
  for (const [file, content] of outputs) await writeFile(new URL(file, root), content);
}
