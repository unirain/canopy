import { expect, test } from 'bun:test';
import { tokenizeCodeLine } from './codeTokenizer';

test('token runs preserve source text including markup and escaped quotes', () => {
  const source = 'const x = "<img src=x onerror=alert(1)>" + 3; // <script>';
  const runs = tokenizeCodeLine(source, 'x.ts');
  expect(runs.map(t => t.text).join('')).toBe(source);
  expect(runs.map(t => t.kind)).toEqual([
    'keyword', 'plain', 'string', 'plain', 'number', 'plain', 'comment',
  ]);
  expect(tokenizeCodeLine('x = "a\\"b" # test', 'x.py').map(t => t.kind))
    .toEqual(['plain', 'string', 'plain', 'comment']);
  expect(tokenizeCodeLine(source, 'x.txt')).toEqual([{ text: source, kind: 'plain' }]);
});
