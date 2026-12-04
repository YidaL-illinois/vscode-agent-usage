const uuid = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i;
const tokenRun = /[A-Za-z0-9_-]{40,}/g;
const bearer = /\bBearer\s+(\S+)/gi;
const localDelimiter = /[\s/\\@"'<>]/u;
const domainCharacter = /[\p{L}\p{N}-]/u;
const letter = /\p{L}/u;
const number = /\p{N}/u;
const maxLocalLength = 64;
const maxDomainLength = 255;
const maxOutputBytes = 16 * 1024;
const truncated = '…(truncated)';
const replacement = '[REDACTED]';

interface Span { start: number; end: number }

function characterAt(text: string, offset: number): string {
  const code = text.codePointAt(offset);
  return code === undefined ? '' : String.fromCodePoint(code);
}

function emailAt(text: string, at: number): Span | undefined {
  let start = at;
  for (let length = 0; start > 0; length++) {
    const trailing = text.charCodeAt(start - 1);
    const prior = start - (trailing >= 0xdc00 && trailing <= 0xdfff &&
      text.charCodeAt(start - 2) >= 0xd800 && text.charCodeAt(start - 2) <= 0xdbff ? 2 : 1);
    if (localDelimiter.test(characterAt(text, prior))) break;
    if (length === maxLocalLength) return;
    start = prior;
  }
  if (start === at) return;

  let end = at + 1;
  let length = 0;
  let labels = 1;
  let letters = 0;
  let hasNumber = false;
  while (end < text.length) {
    const char = characterAt(text, end);
    if (domainCharacter.test(char)) {
      if (letter.test(char)) letters++;
      if (number.test(char)) hasNumber = true;
    } else if (char === '.' && length > 0 && domainCharacter.test(characterAt(text, end + 1))) {
      labels++;
      letters = 0;
      hasNumber = false;
    } else {
      break;
    }
    if (++length > maxDomainLength) return;
    end += char.length;
  }
  if (labels > 1 && letters >= 2 && !hasNumber) return { start, end };
}

function* emails(text: string): IterableIterator<Span> {
  for (let at = text.indexOf('@'); at !== -1; at = text.indexOf('@', at + 1)) {
    const span = emailAt(text, at);
    if (span) yield span;
  }
}

function outputEnd(text: string): number {
  if (text.length <= maxOutputBytes / 3) return text.length;
  let bytes = 0;
  let end = 0;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (bytes > maxOutputBytes) break;
    end += char.length;
  }
  return end;
}

function maskSpans(text: string, spans: Span[], marker = replacement): string {
  spans.sort((a, b) => a.start - b.start);
  let result = '';
  let cursor = 0;
  for (let i = 0; i < spans.length; i++) {
    const { start } = spans[i];
    let { end } = spans[i];
    while (i + 1 < spans.length && spans[i + 1].start <= end) {
      end = Math.max(end, spans[++i].end);
    }
    result += text.slice(cursor, start) + marker;
    cursor = end;
  }
  return result + text.slice(cursor);
}

export function redactExact(text: string, redactors: SecretRedactor[], marker = replacement): string {
  return maskSpans(text, redactors.flatMap(redactor => redactor.matches(text)), marker);
}

export function redactPath(path: string, ...redactors: SecretRedactor[]): string {
  const spans = redactors.flatMap(redactor => redactor.matches(path));
  for (const segment of path.matchAll(/[^/\\]+/g)) {
    const value = segment[0];
    if (uuid.test(value) || /[a-z0-9_-]{24}/i.test(value) || !emails(value).next().done) {
      spans.push({ start: segment.index, end: segment.index + value.length });
    }
  }
  return maskSpans(path, spans);
}

export function redact(text: string, ...redactors: SecretRedactor[]): string {
  return truncateOutput(redactText(text, redactors));
}

export function truncateOutput(text: string): string {
  const end = outputEnd(text);
  return end < text.length ? text.slice(0, end) + truncated : text;
}

function genericSpans(text: string): Span[] {
  const spans = [...emails(text)];
  for (const rule of [new RegExp(uuid, 'gi'), tokenRun]) {
    for (const match of text.matchAll(rule)) {
      spans.push({ start: match.index, end: match.index + match[0].length });
    }
  }
  // A later eyJ in the same header run would have the same dots and payload.
  // Consume the header even on a miss now that input is scanned before truncation.
  const headers = /\beyJ[A-Za-z0-9_-]*/g;
  const tail = /\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/y;
  let header;
  while ((header = headers.exec(text))) {
    tail.lastIndex = headers.lastIndex;
    if (tail.test(text)) {
      spans.push({ start: header.index, end: tail.lastIndex });
      headers.lastIndex = tail.lastIndex;
    }
  }
  for (const match of text.matchAll(bearer)) {
    const end = match.index + match[0].length;
    spans.push({ start: end - match[1].length, end });
  }
  return spans;
}

export function redactText(text: string, redactors: SecretRedactor[] = []): string {
  const exact = redactors.flatMap(redactor => redactor.matches(text));
  if (exact.length) {
    // Preserve a whole email or token even if an exact match splits its syntax.
    text = maskSpans(text, [...exact, ...genericSpans(text)]);
  }
  return maskSpans(text, genericSpans(text))
    .replace(/\bBearer\s+\[REDACTED\]/gi, 'Bearer [REDACTED]');
}

export class SecretRedactor {
  private readonly values = new Set<string>();

  register(value: string): void {
    if (value) this.values.add(value);
  }

  matches(text: string): Span[] {
    const spans: Span[] = [];
    for (const value of this.values) {
      for (let start = text.indexOf(value); start !== -1; start = text.indexOf(value, start + 1)) {
        spans.push({ start, end: start + value.length });
      }
    }
    return spans;
  }

  contains(text: string): boolean {
    for (const value of this.values) {
      if (text.includes(value)) return true;
    }
    return false;
  }

  clear(): void {
    this.values.clear();
  }
}
