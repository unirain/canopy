import { useState } from 'react';
import DOMPurify from 'dompurify';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Edit3,
  MessageSquarePlus,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import type {
  Annotation,
  CreateAnnotationInput,
  DiffFileEntry,
} from '../../types/ipc';
import { extractLineSnippet } from '../../components/diff/DiffRendererAdapter';
import type { ComposerDraft } from './reviewStore';

interface PurifierLike {
  sanitize: (dirty: string, cfg?: Record<string, unknown>) => string;
}

let cachedPurifier: PurifierLike | null = null;

function ensureSpecCompliantNodeName(win: Window): boolean {
  // happy-dom@17 overrides `nodeName` on Element/Text prototypes while leaving
  // `Node.prototype.nodeName` returning `""`, which breaks DOMPurify's cached getter.
  // Real browsers (WKWebView/Chromium/Firefox) already pass this probe unchanged.
  try {
    const winWithDom = win as Window & typeof globalThis;
    const nodeDesc = Object.getOwnPropertyDescriptor(
      winWithDom.Node.prototype,
      'nodeName'
    );
    const elemDesc = Object.getOwnPropertyDescriptor(
      winWithDom.Element.prototype,
      'nodeName'
    );
    const probeEl = win.document.createElement('div');
    if (
      nodeDesc?.get &&
      elemDesc?.get &&
      nodeDesc.configurable &&
      nodeDesc.get.call(probeEl) === ''
    ) {
      const origNodeName = nodeDesc.get;
      const elemNodeName = elemDesc.get;
      Object.defineProperty(winWithDom.Node.prototype, 'nodeName', {
        configurable: true,
        enumerable: true,
        get(this: Node) {
          switch (this.nodeType) {
            case 1:
              return elemNodeName.call(this);
            case 3:
              return '#text';
            case 8:
              return '#comment';
            case 9:
              return '#document';
            case 11:
              return '#document-fragment';
            default:
              return origNodeName.call(this);
          }
        },
      });
      return true;
    }
  } catch {
    // Non-configurable real browser DOM — no shim needed.
  }
  return false;
}

function getDomPurifier(): PurifierLike {
  if (cachedPurifier) {
    return cachedPurifier;
  }
  const patchedHappyDom =
    typeof window !== 'undefined' ? ensureSpecCompliantNodeName(window) : false;
  const candidate = DOMPurify as unknown as
    | (PurifierLike & ((win: Window) => PurifierLike))
    | ((win: Window) => PurifierLike);
  if (patchedHappyDom && typeof candidate === 'function' && typeof window !== 'undefined') {
    cachedPurifier = candidate(window);
    return cachedPurifier;
  }
  if (
    candidate &&
    typeof (candidate as PurifierLike).sanitize === 'function'
  ) {
    cachedPurifier = candidate as PurifierLike;
    return cachedPurifier;
  }
  if (typeof candidate === 'function' && typeof window !== 'undefined') {
    cachedPurifier = candidate(window);
    return cachedPurifier;
  }
  throw new Error('DOMPurify requires an active DOM window');
}

export const SAFE_DOMPURIFY_CONFIG: Record<string, unknown> = {
  ALLOWED_TAGS: [
    'p',
    'br',
    'strong',
    'em',
    'del',
    'code',
    'pre',
    'blockquote',
    'ul',
    'ol',
    'li',
    'h1',
    'h2',
    'h3',
    'h4',
    'a',
    'hr',
  ],
  ALLOWED_ATTR: ['href', 'title', 'target', 'rel', 'class'],
  ALLOW_DATA_ATTR: false,
  FORBID_TAGS: [
    'script',
    'style',
    'iframe',
    'object',
    'embed',
    'img',
    'svg',
    'math',
    'form',
    'input',
    'button',
  ],
  FORBID_ATTR: [
    'onerror',
    'onload',
    'onclick',
    'onmouseover',
    'onfocus',
    'onblur',
    'style',
    'srcdoc',
  ],
  // Allow only https:, http:, mailto: schemes or scheme-less attribute values (such as rel/target).
  ALLOWED_URI_REGEXP:
    /^(?:(?:https?|mailto):|[^a-z]|[a-z+.-]+(?:[^a-z+.-:]|$))/i,
};

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isSafeLinkUrl(rawUrl: string): boolean {
  const cleaned = rawUrl
    .split('')
    .filter((ch) => ch.charCodeAt(0) > 0x1f && ch.charCodeAt(0) !== 0x7f)
    .join('')
    .trim();
  return /^(?:https?:|mailto:)/i.test(cleaned);
}

function renderInlineMarkdown(text: string): string {
  // 1. Stash inline code spans first with escaped contents.
  const tokens: string[] = [];
  let work = text.replace(/`([^`\n]+)`/g, (_match, code: string) => {
    const token = `\u0000TOK_${tokens.length}\u0000`;
    tokens.push(`<code>${escapeHtml(code)}</code>`);
    return token;
  });

  // 2. Stash Markdown links [label](url), supporting balanced parentheses inside URLs
  // while blocking javascript:/data:/vbscript: URLs.
  work = work.replace(
    /\[([^\]]+)\]\(((?:[^()\s]+|\([^()\s]*\))+)(?:\s+"[^"]*")?\)/g,
    (_match, label: string, rawTarget: string) => {
      const url = rawTarget.trim();
      const safeLabel = escapeHtml(label);
      const token = `\u0000TOK_${tokens.length}\u0000`;
      if (!isSafeLinkUrl(url)) {
        tokens.push(safeLabel);
      } else {
        tokens.push(
          `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${safeLabel}</a>`
        );
      }
      return token;
    }
  );

  // 3. Strictly escape ALL remaining raw HTML so raw user tags (`<script>`, `<img onerror=...>`,
  // `<a href="javascript:...">`) can NEVER enter the HTML tree unescaped (`SEC-004`).
  work = escapeHtml(work);

  // 4. Apply safe inline Markdown emphasis on already-escaped text.
  work = work.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  work = work.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  work = work.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');

  // 5. Restore stashed safe inline code & link tokens.
  work = work.replace(
    // eslint-disable-next-line no-control-regex
    /\u0000TOK_(\d+)\u0000/g,
    (_m, idx: string) => tokens[Number(idx)] ?? ''
  );

  return work;
}

function markdownToUnsafeHtml(markdown: string): string {
  const normalized = markdown.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  const htmlParts: string[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block (``` or longer)
    const fenceMatch = /^(`{3,})([^\s`]*)\s*$/.exec(line.trimStart());
    if (fenceMatch) {
      const fence = fenceMatch[1];
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length) {
        if (lines[i].trimStart().startsWith(fence)) {
          i += 1;
          break;
        }
        codeLines.push(lines[i]);
        i += 1;
      }
      htmlParts.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
      continue;
    }

    if (line.trim().length === 0) {
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^(?:---+|\*\*\*+|___+)\s*$/.test(line.trim())) {
      htmlParts.push('<hr />');
      i += 1;
      continue;
    }

    // Heading (# .. ####)
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(line);
    if (headingMatch) {
      const level = headingMatch[1].length;
      htmlParts.push(
        `<h${level}>${renderInlineMarkdown(headingMatch[2].trim())}</h${level}>`
      );
      i += 1;
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      htmlParts.push(
        `<blockquote><p>${quoteLines.map(renderInlineMarkdown).join('<br />')}</p></blockquote>`
      );
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(
          `<li>${renderInlineMarkdown(lines[i].replace(/^\s*[-*+]\s+/, ''))}</li>`
        );
        i += 1;
      }
      htmlParts.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(
          `<li>${renderInlineMarkdown(lines[i].replace(/^\s*\d+\.\s+/, ''))}</li>`
        );
        i += 1;
      }
      htmlParts.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    // Paragraph (consume consecutive plain lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim().length > 0 &&
      !/^`{3,}/.test(lines[i].trimStart()) &&
      !/^#{1,4}\s+/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i])
    ) {
      paraLines.push(renderInlineMarkdown(lines[i]));
      i += 1;
    }
    htmlParts.push(`<p>${paraLines.join('<br />')}</p>`);
  }

  return htmlParts.join('');
}

/**
 * Runs `dompurify` directly against an HTML string using our strict `SEC-004` allowlist.
 */
export function sanitizeHtmlWithDomPurify(html: string): string {
  const purifier = getDomPurifier();
  return purifier.sanitize(html, SAFE_DOMPURIFY_CONFIG);
}

/**
 * Renders user-authored Markdown to strictly sanitized HTML via `dompurify` (`SEC-004`).
 * First prevents any raw unescaped HTML from entering the AST, then enforces `dompurify`
 * allowlisting blocking `<script>`, `<img>`, `<svg>`, inline event handlers (`onerror=`,
 * `onload=`), and `javascript:` / `data:` URLs.
 */
export function renderSafeMarkdown(markdown: string): string {
  const rawHtml = markdownToUnsafeHtml(markdown);
  return sanitizeHtmlWithDomPurify(rawHtml);
}

let markdownStylesInjected = false;

function ensureMarkdownStyles(): void {
  if (markdownStylesInjected || typeof document === 'undefined') {
    return;
  }
  if (document.getElementById('wa-safe-markdown-styles')) {
    markdownStylesInjected = true;
    return;
  }
  const style = document.createElement('style');
  style.id = 'wa-safe-markdown-styles';
  style.textContent = `
    .wa-safe-markdown p { margin: 0 0 6px; }
    .wa-safe-markdown p:last-child { margin-bottom: 0; }
    .wa-safe-markdown code {
      font-family: var(--font-mono);
      font-size: 11px;
      padding: 1px 4px;
      border-radius: 4px;
      background: var(--bg-surface);
      border: 1px solid var(--border-subtle);
    }
    .wa-safe-markdown pre {
      margin: 6px 0;
      padding: 6px 8px;
      border-radius: 6px;
      background: var(--bg-surface);
      border: 1px solid var(--border-subtle);
      overflow-x: auto;
    }
    .wa-safe-markdown pre code {
      padding: 0;
      border: none;
      background: transparent;
    }
    .wa-safe-markdown ul, .wa-safe-markdown ol {
      margin: 4px 0;
      padding-left: 18px;
    }
    .wa-safe-markdown blockquote {
      margin: 4px 0;
      padding-left: 10px;
      border-left: 2px solid var(--border-strong);
      color: var(--text-secondary);
    }
    .wa-safe-markdown a {
      color: var(--accent);
      text-decoration: underline;
    }
    .wa-safe-markdown h1, .wa-safe-markdown h2, .wa-safe-markdown h3, .wa-safe-markdown h4 {
      margin: 6px 0 4px;
      font-size: 12.5px;
      font-weight: 600;
    }
  `;
  document.head.appendChild(style);
  markdownStylesInjected = true;
}

/**
 * Strips common leading whitespace solely for compact UI preview cards while leaving
 * persisted `snippetText` and exported Markdown untouched.
 */
export function dedentSnippetForPreview(snippet: string): string {
  const lines = snippet.replace(/\r\n/g, '\n').split('\n');
  let minIndent = Number.POSITIVE_INFINITY;
  for (const line of lines) {
    if (line.trim().length === 0) continue;
    const match = /^[ \t]+/.exec(line);
    const indent = match ? match[0].length : 0;
    if (indent < minIndent) minIndent = indent;
  }
  if (!Number.isFinite(minIndent) || minIndent === 0) {
    return snippet;
  }
  return lines
    .map((line) => (line.trim().length === 0 ? '' : line.slice(minIndent)))
    .join('\n');
}

export function SafeMarkdownBody({
  markdown,
  testId,
}: {
  markdown: string;
  testId?: string;
}) {
  ensureMarkdownStyles();
  const sanitized = renderSafeMarkdown(markdown);
  return (
    <div
      data-testid={testId}
      className="wa-safe-markdown"
      style={{
        fontSize: 12.5,
        lineHeight: 1.5,
        color: 'var(--text-primary)',
        wordBreak: 'break-word',
      }}
      dangerouslySetInnerHTML={{ __html: sanitized }}
    />
  );
}

export function AnnotationStatusBadge({
  status,
  testId,
}: {
  status: Annotation['status'];
  testId?: string;
}) {
  if (status === 'outdated') {
    return (
      <span
        data-testid={testId}
        className="badge badge-warn"
        title="Anchored lines changed externally — original snippet preserved"
        style={{ fontSize: 10.5, fontWeight: 600 }}
      >
        <AlertTriangle size={10} aria-hidden="true" />
        Outdated
      </span>
    );
  }
  if (status === 'resolved') {
    return (
      <span
        data-testid={testId}
        className="badge badge-add"
        style={{ fontSize: 10.5, fontWeight: 600 }}
      >
        <CheckCircle2 size={10} aria-hidden="true" />
        Resolved
      </span>
    );
  }
  return (
    <span
      data-testid={testId}
      className="badge"
      style={{
        fontSize: 10.5,
        fontWeight: 600,
        background: 'var(--bg-selected)',
        color: 'var(--accent)',
        borderColor: 'transparent',
      }}
    >
      Open
    </span>
  );
}

export function formatLineAnchor(
  startLine: number,
  endLine: number,
  side: 'old' | 'new'
): string {
  const minLine = Math.min(startLine, endLine);
  const maxLine = Math.max(startLine, endLine);
  const range = minLine === maxLine ? `L${minLine}` : `L${minLine}-L${maxLine}`;
  return `${range} (${side})`;
}

export interface AnnotationThreadProps {
  file: DiffFileEntry;
  scopeKey: string;
  annotations: Annotation[];
  composerDraft: ComposerDraft | null;
  onUpdateDraft: (patch: Partial<Omit<ComposerDraft, 'fileKey'>>) => void;
  onCancelComposer: () => void;
  onStartNewNote: () => void;
  onSubmitNewNote: (input: CreateAnnotationInput) => Promise<void>;
  onUpdateAnnotation: (
    id: string,
    bodyMarkdown?: string | null,
    status?: Annotation['status'] | null
  ) => Promise<void>;
  onDeleteAnnotation: (id: string) => Promise<void>;
  onClosePanel?: () => void;
  errorMessage?: string | null;
}

export function AnnotationThread({
  file,
  scopeKey,
  annotations,
  composerDraft,
  onUpdateDraft,
  onCancelComposer,
  onStartNewNote,
  onSubmitNewNote,
  onUpdateAnnotation,
  onDeleteAnnotation,
  onClosePanel,
  errorMessage,
}: AnnotationThreadProps) {
  const [composerTab, setComposerTab] = useState<'write' | 'preview'>('write');
  const [submitting, setSubmitting] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBody, setEditBody] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const sortedAnnotations = [...annotations].sort(
    (a, b) =>
      a.startLine - b.startLine ||
      a.endLine - b.endLine ||
      a.createdAt.localeCompare(b.createdAt)
  );

  const handleRangeChange = (
    nextSide: 'old' | 'new',
    nextStart: number,
    nextEnd: number
  ) => {
    const safeStart = Math.max(1, Number.isFinite(nextStart) ? nextStart : 1);
    const safeEnd = Math.max(safeStart, Number.isFinite(nextEnd) ? nextEnd : safeStart);
    const extracted = extractLineSnippet(file, nextSide, safeStart, safeEnd);
    onUpdateDraft({
      side: nextSide,
      startLine: safeStart,
      endLine: safeEnd,
      snippetText: extracted,
    });
  };

  const handleCreateSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!composerDraft || !composerDraft.bodyMarkdown.trim() || submitting) {
      return;
    }
    setSubmitting(true);
    try {
      await onSubmitNewNote({
        repoCommonGitDir: file.repoCommonGitDir,
        repoName: file.repoName,
        worktreePath: file.worktreePath,
        worktreeName: file.worktreeName,
        branchOrSha: file.branchOrSha,
        scopeKey,
        filePath: file.path,
        side: composerDraft.side,
        startLine: Math.min(composerDraft.startLine, composerDraft.endLine),
        endLine: Math.max(composerDraft.startLine, composerDraft.endLine),
        snippetText: composerDraft.snippetText,
        bodyMarkdown: composerDraft.bodyMarkdown.trim(),
      });
      setComposerTab('write');
    } catch {
      // Error surfaced via parent store.
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveEdit = async (ann: Annotation) => {
    if (!editBody.trim() || busyId) return;
    setBusyId(ann.id);
    try {
      await onUpdateAnnotation(ann.id, editBody.trim(), null);
      setEditingId(null);
      setEditBody('');
    } catch {
      // Error surfaced via parent store.
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleResolve = async (ann: Annotation) => {
    if (busyId) return;
    setBusyId(ann.id);
    try {
      const nextStatus: Annotation['status'] =
        ann.status === 'resolved' ? 'open' : 'resolved';
      await onUpdateAnnotation(ann.id, null, nextStatus);
    } catch {
      // Error surfaced via parent store.
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (ann: Annotation) => {
    if (busyId) return;
    setBusyId(ann.id);
    try {
      await onDeleteAnnotation(ann.id);
    } catch {
      // Error surfaced via parent store.
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section
      data-testid={`annotation-thread-${file.path}`}
      aria-label={`Review annotations for ${file.path}`}
      onClick={(e) => e.stopPropagation()}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        background: 'var(--bg-surface)',
        color: 'var(--text-primary)',
      }}
    >
      {/* Thread Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          paddingBottom: 8,
          borderBottom: '1px solid var(--border-subtle)',
        }}
      >
        <div style={{ minWidth: 0, flex: 1 }}>
          <div
            className="mono"
            style={{
              fontSize: 12,
              fontWeight: 600,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
            title={file.path}
          >
            {file.path}
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            {sortedAnnotations.length} note{sortedAnnotations.length === 1 ? '' : 's'} · scope:{' '}
            <span className="mono">{scopeKey}</span>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          {!composerDraft && (
            <button
              type="button"
              className="btn btn-primary"
              data-testid="annotation-thread-add-btn"
              onClick={onStartNewNote}
              style={{ padding: '3px 8px', fontSize: 11.5 }}
            >
              <MessageSquarePlus size={12} />
              Add Note
            </button>
          )}
          {onClosePanel && (
            <button
              type="button"
              className="btn"
              aria-label="Close annotation panel"
              data-testid="annotation-thread-close-btn"
              onClick={onClosePanel}
              style={{ padding: '3px 6px' }}
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>

      {errorMessage && (
        <div
          role="alert"
          data-testid="annotation-thread-error"
          style={{
            padding: '7px 10px',
            borderRadius: 6,
            background: 'var(--danger-bg)',
            color: 'var(--danger-fg)',
            fontSize: 11.5,
          }}
        >
          {errorMessage}
        </div>
      )}

      {/* New Annotation Composer */}
      {composerDraft && (
        <form
          data-testid="annotation-composer"
          onSubmit={(e) => void handleCreateSubmit(e)}
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            padding: 10,
            borderRadius: 8,
            background: 'var(--bg-surface-elevated)',
            border: '1px solid var(--border-strong)',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 6,
              flexWrap: 'wrap',
            }}
          >
            <strong style={{ fontSize: 12 }}>New Review Annotation</strong>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5 }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <span style={{ color: 'var(--text-muted)' }}>Side</span>
                <select
                  data-testid="composer-side-select"
                  value={composerDraft.side}
                  onChange={(e) =>
                    handleRangeChange(
                      e.target.value === 'old' ? 'old' : 'new',
                      composerDraft.startLine,
                      composerDraft.endLine
                    )
                  }
                  style={{
                    padding: '2px 5px',
                    borderRadius: 4,
                    border: '1px solid var(--border-strong)',
                    background: 'var(--bg-surface)',
                    fontSize: 11,
                  }}
                >
                  <option value="new">new (+)</option>
                  <option value="old">old (-)</option>
                </select>
              </label>

              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <span style={{ color: 'var(--text-muted)' }}>From L</span>
                <input
                  type="number"
                  min={1}
                  data-testid="composer-start-line"
                  value={composerDraft.startLine}
                  onChange={(e) => {
                    const nextStart = Math.max(1, Number.parseInt(e.target.value, 10) || 1);
                    const nextEnd = Math.max(nextStart, composerDraft.endLine);
                    handleRangeChange(composerDraft.side, nextStart, nextEnd);
                  }}
                  style={{
                    width: 56,
                    padding: '2px 5px',
                    borderRadius: 4,
                    border: '1px solid var(--border-strong)',
                    background: 'var(--bg-surface)',
                    fontSize: 11,
                  }}
                />
              </label>

              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <span style={{ color: 'var(--text-muted)' }}>To L</span>
                <input
                  type="number"
                  min={composerDraft.startLine}
                  data-testid="composer-end-line"
                  value={composerDraft.endLine}
                  onChange={(e) => {
                    const nextEnd = Math.max(
                      composerDraft.startLine,
                      Number.parseInt(e.target.value, 10) || composerDraft.startLine
                    );
                    handleRangeChange(composerDraft.side, composerDraft.startLine, nextEnd);
                  }}
                  style={{
                    width: 56,
                    padding: '2px 5px',
                    borderRadius: 4,
                    border: '1px solid var(--border-strong)',
                    background: 'var(--bg-surface)',
                    fontSize: 11,
                  }}
                />
              </label>
            </div>
          </div>

          {/* Quick hunk range chips */}
          {file.hunks.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>Quick anchor:</span>
              {file.hunks.slice(0, 4).map((hunk) => {
                const start = Math.max(1, hunk.newStart || hunk.oldStart || 1);
                const end = Math.max(
                  start,
                  start + Math.max(0, (hunk.newLines || hunk.oldLines || 1) - 1)
                );
                return (
                  <button
                    key={hunk.index}
                    type="button"
                    className="btn"
                    onClick={() => handleRangeChange('new', start, end)}
                    style={{ padding: '1px 6px', fontSize: 10.5 }}
                  >
                    H{hunk.index + 1}: L{start}
                    {end !== start ? `-L${end}` : ''}
                  </button>
                );
              })}
            </div>
          )}

          {/* Anchored code snippet preview */}
          {composerDraft.snippetText && (
            <pre
              data-testid="composer-snippet-preview"
              className="mono"
              style={{
                margin: 0,
                padding: '6px 8px',
                borderRadius: 6,
                background: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
                fontSize: 11,
                lineHeight: 1.45,
                maxHeight: 110,
                overflow: 'auto',
                whiteSpace: 'pre',
              }}
            >
              {dedentSnippetForPreview(composerDraft.snippetText)}
            </pre>
          )}

          {/* Write / Preview tabs */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <button
              type="button"
              className={`btn ${composerTab === 'write' ? 'btn-primary' : ''}`}
              onClick={() => setComposerTab('write')}
              style={{ padding: '2px 8px', fontSize: 11 }}
            >
              Write
            </button>
            <button
              type="button"
              data-testid="composer-preview-tab"
              className={`btn ${composerTab === 'preview' ? 'btn-primary' : ''}`}
              onClick={() => setComposerTab('preview')}
              style={{ padding: '2px 8px', fontSize: 11 }}
            >
              Preview
            </button>
            <span style={{ marginLeft: 'auto', fontSize: 10.5, color: 'var(--text-muted)' }}>
              Markdown · Cmd+Enter to save
            </span>
          </div>

          {composerTab === 'write' ? (
            <textarea
              data-testid="composer-body-textarea"
              aria-label="Annotation Markdown comment"
              placeholder="Write review feedback in Markdown (e.g. edge cases, refactor suggestions for AI/peers)..."
              rows={3}
              value={composerDraft.bodyMarkdown}
              onChange={(e) => onUpdateDraft({ bodyMarkdown: e.target.value })}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault();
                  void handleCreateSubmit();
                }
              }}
              style={{
                width: '100%',
                resize: 'vertical',
                padding: '7px 9px',
                borderRadius: 6,
                border: '1px solid var(--border-strong)',
                background: 'var(--bg-surface)',
                fontSize: 12.5,
                lineHeight: 1.45,
              }}
            />
          ) : (
            <div
              data-testid="composer-markdown-preview"
              style={{
                minHeight: 68,
                padding: '7px 9px',
                borderRadius: 6,
                border: '1px solid var(--border-subtle)',
                background: 'var(--bg-surface)',
              }}
            >
              {composerDraft.bodyMarkdown.trim() ? (
                <SafeMarkdownBody markdown={composerDraft.bodyMarkdown} />
              ) : (
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  Nothing to preview yet.
                </span>
              )}
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
            <button
              type="button"
              className="btn"
              data-testid="composer-cancel-btn"
              onClick={onCancelComposer}
              disabled={submitting}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              data-testid="composer-submit-btn"
              disabled={submitting || !composerDraft.bodyMarkdown.trim()}
            >
              <Check size={12} />
              {submitting ? 'Saving…' : 'Save Note'}
            </button>
          </div>
        </form>
      )}

      {/* Existing Annotation Cards */}
      {sortedAnnotations.length === 0 && !composerDraft ? (
        <div
          data-testid="annotation-thread-empty"
          style={{
            padding: '18px 12px',
            textAlign: 'center',
            color: 'var(--text-muted)',
            fontSize: 12,
          }}
        >
          No review notes on this file yet. Click <strong>Add Note</strong> or press{' '}
          <kbd className="mono">⌘⇧A</kbd> to anchor feedback to a line or range.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {sortedAnnotations.map((ann) => {
            const isEditing = editingId === ann.id;
            const isBusy = busyId === ann.id;
            return (
              <article
                key={ann.id}
                data-testid={`annotation-card-${ann.id}`}
                data-annotation-status={ann.status}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  padding: 10,
                  borderRadius: 8,
                  border:
                    ann.status === 'outdated'
                      ? '1px solid var(--warn-fg)'
                      : '1px solid var(--border-subtle)',
                  background: 'var(--bg-surface-elevated)',
                  opacity: ann.status === 'resolved' ? 0.78 : 1,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 6,
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span className="badge mono" style={{ fontSize: 10.5 }}>
                      {formatLineAnchor(ann.startLine, ann.endLine, ann.side)}
                    </span>
                    <AnnotationStatusBadge
                      status={ann.status}
                      testId={`annotation-status-${ann.id}`}
                    />
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <button
                      type="button"
                      className="btn"
                      data-testid={`annotation-edit-btn-${ann.id}`}
                      disabled={isBusy}
                      onClick={() => {
                        setEditingId(ann.id);
                        setEditBody(ann.bodyMarkdown);
                      }}
                      style={{ padding: '2px 6px', fontSize: 11 }}
                      title="Edit note"
                    >
                      <Edit3 size={11} />
                      Edit
                    </button>
                    <button
                      type="button"
                      className="btn"
                      data-testid={`annotation-resolve-btn-${ann.id}`}
                      disabled={isBusy}
                      onClick={() => void handleToggleResolve(ann)}
                      style={{ padding: '2px 6px', fontSize: 11 }}
                    >
                      {ann.status === 'resolved' ? (
                        <>
                          <RotateCcw size={11} />
                          Reopen
                        </>
                      ) : (
                        <>
                          <CheckCircle2 size={11} />
                          Resolve
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      className="btn"
                      data-testid={`annotation-delete-btn-${ann.id}`}
                      aria-label={`Delete annotation ${ann.id}`}
                      disabled={isBusy}
                      onClick={() => void handleDelete(ann)}
                      style={{ padding: '2px 6px', fontSize: 11, color: 'var(--danger-fg)' }}
                      title="Delete note"
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                </div>

                {ann.status === 'outdated' && (
                  <div
                    data-testid={`annotation-outdated-notice-${ann.id}`}
                    style={{
                      fontSize: 11,
                      color: 'var(--warn-fg)',
                      background: 'var(--warn-bg)',
                      padding: '4px 7px',
                      borderRadius: 5,
                    }}
                  >
                    Anchored code changed externally — original snippet & comment preserved.
                  </div>
                )}

                {ann.snippetText && (
                  <pre
                    className="mono"
                    style={{
                      margin: 0,
                      padding: '5px 8px',
                      borderRadius: 5,
                      background: 'var(--bg-surface)',
                      border: '1px solid var(--border-subtle)',
                      fontSize: 11,
                      lineHeight: 1.45,
                      overflowX: 'auto',
                      maxHeight: 90,
                    }}
                  >
                    {dedentSnippetForPreview(ann.snippetText)}
                  </pre>
                )}

                {isEditing ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <textarea
                      data-testid={`annotation-edit-textarea-${ann.id}`}
                      rows={3}
                      value={editBody}
                      onChange={(e) => setEditBody(e.target.value)}
                      style={{
                        width: '100%',
                        padding: '6px 8px',
                        borderRadius: 6,
                        border: '1px solid var(--border-strong)',
                        background: 'var(--bg-surface)',
                        fontSize: 12.5,
                      }}
                    />
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          setEditingId(null);
                          setEditBody('');
                        }}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary"
                        data-testid={`annotation-edit-save-${ann.id}`}
                        disabled={isBusy || !editBody.trim()}
                        onClick={() => void handleSaveEdit(ann)}
                      >
                        Save
                      </button>
                    </div>
                  </div>
                ) : (
                  <SafeMarkdownBody
                    markdown={ann.bodyMarkdown}
                    testId={`annotation-body-${ann.id}`}
                  />
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
