// Stable across workspace sorting, rescans and linked worktrees.
const colors = ['#3565ae', '#117867', '#93552d', '#7353a7', '#ac4166', '#266f90', '#65752a', '#99512f'];

export function RepoGlyph({ name }: { name: string }) {
  const words = name.trim().split(/[^\p{Letter}\p{Number}]+/u).filter(Boolean);
  const initials = words.length > 1
    ? words.slice(0, 2).map(word => Array.from(word)[0]).join('')
    : Array.from(words[0] || name.trim() || '?').slice(0, 2).join('');
  let hash = 0;
  for (const char of name) hash = (Math.imul(hash, 31) + char.codePointAt(0)!) >>> 0;
  return <span aria-hidden="true" className="repo-glyph" style={{ backgroundColor: colors[hash % colors.length] }}>
    {initials.toUpperCase()}
  </span>;
}
