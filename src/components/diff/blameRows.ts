import type { DiffFileEntry, DiffHunk, DiffLine } from '../../types/ipc';
import type { DiffViewLayout } from '../../types/slots';

export type BlameRow =
  | { header: string; hunk?: DiffHunk }
  | { old?: DiffLine; next?: DiffLine };

// Stage and Unstage operate against the index. For mixed files only the raw
// combined patch has the two coordinate systems used by Git Blame.
function patchHunks(patch: string): DiffHunk[] {
  const result: DiffHunk[] = [];
  let oldLine = 0;
  let newLine = 0;
  let hunk: DiffHunk | undefined;
  for (const text of patch.split(/\r?\n/)) {
    const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
    if (m) {
      oldLine = Number(m[1]);
      newLine = Number(m[3]);
      hunk = {
        index: result.length, header: text, staged: false, lines: [],
        oldStart: oldLine, oldLines: Number(m[2] ?? 1),
        newStart: newLine, newLines: Number(m[4] ?? 1),
      };
      result.push(hunk);
    } else if (hunk) {
      const content = text.slice(1);
      switch (text[0]) {
        case '+': hunk.lines.push({ kind: 'add', newLine: newLine++, content }); break;
        case '-': hunk.lines.push({ kind: 'del', oldLine: oldLine++, content }); break;
        case ' ': hunk.lines.push({ kind: 'context', oldLine: oldLine++, newLine: newLine++, content }); break;
      }
    }
  }
  return result;
}

function contentLines(content?: string) {
  if (!content) return [];
  const lines = content.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

export function blameRows(file: DiffFileEntry, layout: DiffViewLayout, expand: boolean): BlameRow[] {
  const mixed = file.staged && file.unstaged;
  const hunks = (mixed || !file.hunks.length) && file.patchText
    ? patchHunks(file.patchText) : file.hunks;
  const rows: BlameRow[] = [];
  const full = expand || !hunks.length;
  const before = full ? contentLines(file.oldContent) : [];
  const after = full ? contentLines(file.newContent) : [];
  let old = 1;
  let next = 1;
  function contextUntil(left: number, right: number) {
    while (old <= left && next <= right && old <= before.length && next <= after.length) {
      const line: DiffLine = { kind: 'context', oldLine: old, newLine: next, content: after[next - 1] };
      rows.push({ old: line, next: line });
      old++;
      next++;
    }
  }

  for (const hunk of hunks) {
    contextUntil(hunk.oldStart - Number(hunk.oldLines > 0), hunk.newStart - Number(hunk.newLines > 0));
    rows.push({ header: hunk.header, hunk: mixed ? undefined : hunk });
    let pair = -1;
    for (const line of hunk.lines) {
      if (line.oldLine != null) old = line.oldLine + 1;
      if (line.newLine != null) next = line.newLine + 1;
      if (line.kind === 'context') {
        pair = -1;
        rows.push({ old: line, next: line });
      } else if (line.kind === 'del') {
        if (pair < 0) pair = rows.length;
        rows.push({ old: line });
      } else if (layout === 'split' && pair >= 0 && pair < rows.length) {
        rows[pair] = { ...rows[pair], next: line };
        if (++pair === rows.length) pair = -1;
      } else {
        rows.push({ next: line });
      }
    }
  }
  contextUntil(before.length, after.length);
  if (!hunks.length) {
    for (; old <= before.length; old++) {
      rows.push({ old: { kind: 'del', oldLine: old, content: before[old - 1] } });
    }
    for (; next <= after.length; next++) {
      rows.push({ next: { kind: 'add', newLine: next, content: after[next - 1] } });
    }
  }
  return rows;
}
