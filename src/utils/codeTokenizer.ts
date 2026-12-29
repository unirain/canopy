export interface SyntaxToken {
  text: string;
  kind: 'plain' | 'keyword' | 'string' | 'comment' | 'number';
}

const CODE_KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'crate',
  'default', 'def', 'defer', 'do', 'elif', 'else', 'enum', 'export', 'extends',
  'extern', 'false', 'finally', 'fn', 'for', 'from', 'func', 'function', 'if',
  'impl', 'import', 'in', 'interface', 'let', 'loop', 'match', 'mod', 'mut', 'new',
  'null', 'package', 'private', 'protected', 'pub', 'public', 'ref', 'return',
  'self', 'Self', 'static', 'struct', 'super', 'switch', 'throw', 'trait', 'true',
  'try', 'type', 'typeof', 'unsafe', 'use', 'var', 'void', 'where', 'while', 'yield',
]);

function supportsCodeHighlighting(filePath: string | null): boolean {
  if (!filePath) return false;
  const lower = filePath.toLowerCase();
  return (
    lower.endsWith('.ts') ||
    lower.endsWith('.tsx') ||
    lower.endsWith('.js') ||
    lower.endsWith('.jsx') ||
    lower.endsWith('.mjs') ||
    lower.endsWith('.rs') ||
    lower.endsWith('.py') ||
    lower.endsWith('.go') ||
    lower.endsWith('.java') ||
    lower.endsWith('.kt') ||
    lower.endsWith('.swift') ||
    lower.endsWith('.c') ||
    lower.endsWith('.h') ||
    lower.endsWith('.cpp') ||
    lower.endsWith('.json') ||
    lower.endsWith('.toml') ||
    lower.endsWith('.sh') ||
    lower.endsWith('.css')
  );
}

export function tokenizeCodeLine(line: string, filePath: string | null): SyntaxToken[] {
  if (!line || !supportsCodeHighlighting(filePath)) {
    return [{ text: line, kind: 'plain' }];
  }

  const isHashCommentLang =
    Boolean(filePath) &&
    (filePath!.endsWith('.py') ||
      filePath!.endsWith('.sh') ||
      filePath!.endsWith('.toml') ||
      filePath!.endsWith('.yml') ||
      filePath!.endsWith('.yaml'));

  const tokens: SyntaxToken[] = [];
  const len = line.length;
  let i = 0;
  let plainStart = 0;

  const flushPlain = (end: number) => {
    if (end > plainStart) {
      tokens.push({ text: line.slice(plainStart, end), kind: 'plain' });
    }
  };

  while (i < len) {
    const ch = line[i];

    // Line comments (`//` or `#`).
    if ((ch === '/' && line[i + 1] === '/') || (isHashCommentLang && ch === '#')) {
      flushPlain(i);
      tokens.push({ text: line.slice(i), kind: 'comment' });
      return tokens;
    }

    // String literals (`"`, `'`, `` ` ``).
    if (ch === '"' || ch === "'" || ch === '`') {
      flushPlain(i);
      const quote = ch;
      let j = i + 1;
      while (j < len) {
        if (line[j] === '\\' && j + 1 < len) {
          j += 2;
          continue;
        }
        if (line[j] === quote) {
          j += 1;
          break;
        }
        j += 1;
      }
      tokens.push({ text: line.slice(i, j), kind: 'string' });
      i = j;
      plainStart = j;
      continue;
    }

    // Numeric literals.
    if (ch >= '0' && ch <= '9' && (i === 0 || !/[A-Za-z0-9_$]/.test(line[i - 1]))) {
      flushPlain(i);
      let j = i + 1;
      while (j < len && /[0-9a-fA-FxXoObB._]/.test(line[j])) {
        j += 1;
      }
      tokens.push({ text: line.slice(i, j), kind: 'number' });
      i = j;
      plainStart = j;
      continue;
    }

    // Keywords.
    if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_') {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_]/.test(line[j])) {
        j += 1;
      }
      const word = line.slice(i, j);
      if (CODE_KEYWORDS.has(word)) {
        flushPlain(i);
        tokens.push({ text: word, kind: 'keyword' });
        plainStart = j;
      }
      i = j;
      continue;
    }

    i += 1;
  }

  flushPlain(len);
  return tokens;
}

export function tokenColor(kind: SyntaxToken['kind']): string | undefined {
  switch (kind) {
    case 'keyword':
      return 'var(--accent)';
    case 'string':
      return 'var(--add-fg)';
    case 'comment':
      return 'var(--text-muted)';
    case 'number':
      return 'var(--warn-fg)';
    case 'plain':
      return undefined;
  }
}
