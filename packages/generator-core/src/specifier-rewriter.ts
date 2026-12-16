export type SpecifierResolver = (specifier: string) => string | null;

function isWordStart(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '$';
}

function isWordChar(ch: string): boolean {
  return isWordStart(ch) || (ch >= '0' && ch <= '9');
}

function skipWhitespaceAndComments(code: string, idx: number): number {
  let i = idx;
  while (i < code.length) {
    const ch = code[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i += 1;
      continue;
    }
    if (ch === '/' && code[i + 1] === '/') {
      i += 2;
      while (i < code.length && code[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && code[i + 1] === '*') {
      i += 2;
      while (i < code.length && !(code[i] === '*' && code[i + 1] === '/')) i += 1;
      i = Math.min(i + 2, code.length);
      continue;
    }
    break;
  }
  return i;
}

function scanQuotedString(
  code: string,
  startQuoteIdx: number
): { value: string; nextIdx: number } | null {
  const quote = code[startQuoteIdx];
  if (quote !== "'" && quote !== '"') {
    return null;
  }
  let i = startQuoteIdx + 1;
  let value = '';
  while (i < code.length) {
    const ch = code[i];
    if (ch === '\\') {
      if (i + 1 < code.length) {
        value += code[i + 1];
        i += 2;
        continue;
      }
      return null;
    }
    if (ch === quote) {
      return { value, nextIdx: i + 1 };
    }
    value += ch;
    i += 1;
  }
  return null;
}

function skipTemplateLiteral(code: string, startTickIdx: number): number {
  let i = startTickIdx + 1;
  while (i < code.length) {
    const ch = code[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '`') {
      return i + 1;
    }
    if (ch === '$' && code[i + 1] === '{') {
      i += 2;
      let depth = 1;
      while (i < code.length && depth > 0) {
        const inner = code[i];
        if (inner === "'" || inner === '"') {
          const str = scanQuotedString(code, i);
          i = str ? str.nextIdx : i + 1;
        } else if (inner === '`') {
          i = skipTemplateLiteral(code, i);
        } else if (inner === '/' && (code[i + 1] === '/' || code[i + 1] === '*')) {
          i = skipWhitespaceAndComments(code, i);
        } else {
          if (inner === '{') depth += 1;
          else if (inner === '}') depth -= 1;
          i += 1;
        }
      }
      continue;
    }
    i += 1;
  }
  return code.length;
}

interface ReplacementSpan {
  start: number;
  end: number;
  text: string;
}

/**
 * Rewrites TypeScript/ESM module specifiers (`import ... from`, `export ... from`,
 * side-effect `import '...'`, dynamic `import('...')`, and `vi.mock/importActual('...')`)
 * without touching comments, prose strings, or template literals.
 */
export function rewriteModuleSpecifiers(code: string, resolve: SpecifierResolver): string {
  const spans: ReplacementSpan[] = [];
  let i = 0;

  const tryRecordSpecifierAt = (quoteIdx: number): number => {
    const parsed = scanQuotedString(code, quoteIdx);
    if (!parsed) return quoteIdx + 1;
    const replacement = resolve(parsed.value);
    if (replacement !== null && replacement !== parsed.value) {
      spans.push({
        start: quoteIdx + 1,
        end: parsed.nextIdx - 1,
        text: replacement,
      });
    }
    return parsed.nextIdx;
  };

  while (i < code.length) {
    const ch = code[i];

    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i += 1;
      continue;
    }
    if (ch === '/' && (code[i + 1] === '/' || code[i + 1] === '*')) {
      i = skipWhitespaceAndComments(code, i);
      continue;
    }
    if (ch === "'" || ch === '"') {
      const str = scanQuotedString(code, i);
      i = str ? str.nextIdx : i + 1;
      continue;
    }
    if (ch === '`') {
      i = skipTemplateLiteral(code, i);
      continue;
    }

    if (isWordStart(ch)) {
      const wordStart = i;
      i += 1;
      while (i < code.length && isWordChar(code[i])) i += 1;
      const word = code.slice(wordStart, i);

      // `import('...')`, `import "..."`
      if (word === 'import') {
        const after = skipWhitespaceAndComments(code, i);
        if (code[after] === "'" || code[after] === '"') {
          i = tryRecordSpecifierAt(after);
          continue;
        }
        if (code[after] === '(') {
          const argStart = skipWhitespaceAndComments(code, after + 1);
          if (code[argStart] === "'" || code[argStart] === '"') {
            i = tryRecordSpecifierAt(argStart);
            continue;
          }
        }
        i = after;
        continue;
      }

      // `from '...'` in static import/export statements
      if (word === 'from') {
        const prevSlice = code.slice(Math.max(0, wordStart - 1), wordStart);
        const after = skipWhitespaceAndComments(code, i);
        if (
          (prevSlice === '' || !isWordChar(prevSlice)) &&
          (code[after] === "'" || code[after] === '"')
        ) {
          i = tryRecordSpecifierAt(after);
          continue;
        }
        i = after;
        continue;
      }

      // `vi.mock('...')` / `vi.importActual('...')`
      if (word === 'vi') {
        const dotIdx = skipWhitespaceAndComments(code, i);
        if (code[dotIdx] === '.') {
          const methodStart = skipWhitespaceAndComments(code, dotIdx + 1);
          let methodEnd = methodStart;
          while (methodEnd < code.length && isWordChar(code[methodEnd])) methodEnd += 1;
          const method = code.slice(methodStart, methodEnd);
          if (method === 'mock' || method === 'doMock' || method === 'importActual') {
            const parenIdx = skipWhitespaceAndComments(code, methodEnd);
            if (code[parenIdx] === '(') {
              const argStart = skipWhitespaceAndComments(code, parenIdx + 1);
              if (code[argStart] === "'" || code[argStart] === '"') {
                i = tryRecordSpecifierAt(argStart);
                continue;
              }
            }
          }
        }
      }

      continue;
    }

    i += 1;
  }

  if (spans.length === 0) {
    return code;
  }

  let out = '';
  let cursor = 0;
  for (const span of spans) {
    out += code.slice(cursor, span.start) + span.text;
    cursor = span.end;
  }
  out += code.slice(cursor);
  return out;
}
