import { useEffect, useRef, useState } from 'react';
import type { Extension } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

export interface InlineCodeMirrorProps {
  filePath: string;
  value: string;
  readOnly?: boolean;
  onChange: (nextValue: string) => void;
  onSave: () => void;
  onCancel: () => void;
}

export function detectLanguageLabel(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.tsx')) return 'TSX';
  if (lower.endsWith('.ts') || lower.endsWith('.mts') || lower.endsWith('.cts')) return 'TypeScript';
  if (lower.endsWith('.jsx')) return 'JSX';
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return 'JavaScript';
  if (lower.endsWith('.rs')) return 'Rust';
  if (lower.endsWith('.py') || lower.endsWith('.pyi')) return 'Python';
  if (lower.endsWith('.json') || lower.endsWith('.jsonc')) return 'JSON';
  if (lower.endsWith('.md') || lower.endsWith('.mdx') || lower.endsWith('.markdown')) {
    return 'Markdown';
  }
  if (lower.endsWith('.css') || lower.endsWith('.scss')) return 'CSS';
  if (lower.endsWith('.html') || lower.endsWith('.htm') || lower.endsWith('.xml') || lower.endsWith('.svg')) {
    return 'HTML';
  }
  return 'Plain Text';
}

function shouldUseTextareaFallback(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return true;
  }
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  if (/HappyDOM|jsdom/i.test(ua)) {
    return true;
  }
  if (typeof Range === 'undefined' || typeof document.createRange !== 'function') {
    return true;
  }
  try {
    const range = document.createRange();
    if (typeof range.getClientRects !== 'function') {
      return true;
    }
  } catch {
    return true;
  }
  return false;
}

function detectPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  } catch {
    return false;
  }
}

async function loadLanguageExtension(filePath: string): Promise<Extension[]> {
  const lower = filePath.toLowerCase();
  try {
    if (lower.endsWith('.tsx')) {
      const { javascript } = await import('@codemirror/lang-javascript');
      return [javascript({ typescript: true, jsx: true })];
    }
    if (lower.endsWith('.ts') || lower.endsWith('.mts') || lower.endsWith('.cts')) {
      const { javascript } = await import('@codemirror/lang-javascript');
      return [javascript({ typescript: true, jsx: false })];
    }
    if (lower.endsWith('.jsx')) {
      const { javascript } = await import('@codemirror/lang-javascript');
      return [javascript({ typescript: false, jsx: true })];
    }
    if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
      const { javascript } = await import('@codemirror/lang-javascript');
      return [javascript({ typescript: false, jsx: false })];
    }
    if (lower.endsWith('.rs')) {
      const { rust } = await import('@codemirror/lang-rust');
      return [rust()];
    }
    if (lower.endsWith('.py') || lower.endsWith('.pyi')) {
      const { python } = await import('@codemirror/lang-python');
      return [python()];
    }
    if (lower.endsWith('.json') || lower.endsWith('.jsonc')) {
      const { json } = await import('@codemirror/lang-json');
      return [json()];
    }
    if (lower.endsWith('.md') || lower.endsWith('.mdx') || lower.endsWith('.markdown')) {
      const { markdown } = await import('@codemirror/lang-markdown');
      return [markdown()];
    }
    if (lower.endsWith('.css') || lower.endsWith('.scss')) {
      const { css } = await import('@codemirror/lang-css');
      return [css()];
    }
    if (
      lower.endsWith('.html') ||
      lower.endsWith('.htm') ||
      lower.endsWith('.xml') ||
      lower.endsWith('.svg')
    ) {
      const { html } = await import('@codemirror/lang-html');
      return [html()];
    }
  } catch {
    return [];
  }
  return [];
}

const DARK_COLOR_MAP: Record<string, string> = {
  '#404740': '#94a3b8',
  '#708': '#c084fc',
  '#219': '#fb923c',
  '#164': '#4ade80',
  '#a11': '#fda4af',
  '#e40': '#fdba74',
  '#00f': '#60a5fa',
  '#30a': '#93c5fd',
  '#085': '#2dd4bf',
  '#167': '#38bdf8',
  '#256': '#67e8f9',
  '#00c': '#a5b4fc',
  '#940': '#94a3b8',
  '#f00': '#f87171',
};

function buildEditorTheme(
  EditorViewCtor: typeof import('@codemirror/view').EditorView,
  HighlightStyleCtor: typeof import('@codemirror/language').HighlightStyle,
  defaultHighlightStyleRef: typeof import('@codemirror/language').defaultHighlightStyle,
  syntaxHighlightingFn: typeof import('@codemirror/language').syntaxHighlighting,
  dark: boolean
): Extension[] {
  const baseTheme = EditorViewCtor.theme(
    {
      '&': {
        backgroundColor: 'var(--bg-surface)',
        color: 'var(--text-primary)',
        fontFamily: 'var(--font-mono)',
        fontSize: '12px',
        lineHeight: '1.55',
        height: '100%',
        minHeight: '260px',
      },
      '.cm-scroller': {
        fontFamily: 'var(--font-mono)',
        overflow: 'auto',
        minHeight: '260px',
        maxHeight: '560px',
      },
      '.cm-content': {
        padding: '10px 0',
        caretColor: 'var(--accent)',
      },
      '.cm-line': {
        padding: '0 10px',
      },
      '.cm-gutters': {
        backgroundColor: 'var(--bg-surface-elevated)',
        color: 'var(--text-muted)',
        borderRight: '1px solid var(--border-subtle)',
        fontSize: '11px',
      },
      '.cm-activeLineGutter': {
        backgroundColor: 'var(--bg-hover)',
        color: 'var(--text-primary)',
      },
      '.cm-activeLine': {
        backgroundColor: dark ? 'rgba(96, 165, 250, 0.08)' : 'rgba(37, 99, 235, 0.05)',
      },
      '.cm-selectionBackground, ::selection': {
        backgroundColor: dark ? 'rgba(96, 165, 250, 0.28) !important' : 'rgba(37, 99, 235, 0.18) !important',
      },
      '.cm-cursor': {
        borderLeftColor: 'var(--accent)',
        borderLeftWidth: '2px',
      },
      '&.cm-focused': {
        outline: 'none',
      },
    },
    { dark }
  );

  if (!dark) {
    return [baseTheme];
  }

  // Remap CodeMirror's default highlight specs to high-contrast dark palette without undeclared transitive deps.
  const darkSpecs = defaultHighlightStyleRef.specs.map((spec) => {
    const color = typeof spec.color === 'string' ? DARK_COLOR_MAP[spec.color] ?? spec.color : undefined;
    return color ? { ...spec, color } : spec;
  });
  const darkHighlight = HighlightStyleCtor.define(darkSpecs);
  return [baseTheme, syntaxHighlightingFn(darkHighlight)];
}

/**
 * Lazy-loaded CodeMirror 6 editor (`DEC-005`, `NFR-001`, `NFR-003`).
 *
 * Uses strictly dynamic `import(...)` so CodeMirror 6 and language grammars are never
 * loaded into the main bundle or idle WebKit heap until a user enters inline edit mode,
 * and destroys the `EditorView` immediately on unmount/save/cancel.
 */
export function InlineCodeMirror({
  filePath,
  value,
  readOnly = false,
  onChange,
  onSave,
  onCancel,
}: InlineCodeMirrorProps) {
  const [useFallback, setUseFallback] = useState<boolean>(() => shouldUseTextareaFallback());
  const [isLoadingEngine, setIsLoadingEngine] = useState<boolean>(() => !shouldUseTextareaFallback());
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const reconfigureReadOnlyRef = useRef<((nextReadOnly: boolean) => void) | null>(null);
  const initialValueRef = useRef(value);
  const readOnlyRef = useRef(readOnly);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const onCancelRef = useRef(onCancel);

  onChangeRef.current = onChange;
  onSaveRef.current = onSave;
  onCancelRef.current = onCancel;
  initialValueRef.current = value;
  readOnlyRef.current = readOnly;

  useEffect(() => {
    if (useFallback) {
      setIsLoadingEngine(false);
      return;
    }

    let cancelled = false;
    let mountedView: EditorView | null = null;
    let mediaQuery: MediaQueryList | null = null;
    let handleThemeChange: ((e: MediaQueryListEvent) => void) | null = null;

    setIsLoadingEngine(true);

    const mountCodeMirror = async () => {
      try {
        const [{ basicSetup }, viewMod, stateMod, langMod, langExtensions] = await Promise.all([
          import('codemirror'),
          import('@codemirror/view'),
          import('@codemirror/state'),
          import('@codemirror/language'),
          loadLanguageExtension(filePath),
        ]);

        if (cancelled || !containerRef.current) {
          return;
        }

        const { EditorView: EditorViewCtor, keymap } = viewMod;
        const { Compartment, EditorState, Prec } = stateMod;
        const { HighlightStyle, defaultHighlightStyle, syntaxHighlighting } = langMod;

        const themeCompartment = new Compartment();
        const readOnlyCompartment = new Compartment();

        const initialDark = detectPrefersDark();

        const shortcutKeymap = Prec.highest(
          keymap.of([
            {
              key: 'Mod-s',
              preventDefault: true,
              run: () => {
                onSaveRef.current();
                return true;
              },
            },
            {
              key: 'Escape',
              preventDefault: true,
              run: () => {
                onCancelRef.current();
                return true;
              },
            },
          ])
        );

        const updateListener = EditorViewCtor.updateListener.of((update) => {
          if (update.docChanged) {
            onChangeRef.current(update.state.doc.toString());
          }
        });

        const state = EditorState.create({
          doc: initialValueRef.current,
          extensions: [
            shortcutKeymap,
            EditorViewCtor.lineWrapping,
            themeCompartment.of(
              buildEditorTheme(
                EditorViewCtor,
                HighlightStyle,
                defaultHighlightStyle,
                syntaxHighlighting,
                initialDark
              )
            ),
            readOnlyCompartment.of(EditorState.readOnly.of(readOnlyRef.current)),
            basicSetup,
            ...langExtensions,
            updateListener,
          ],
        });

        mountedView = new EditorViewCtor({
          state,
          parent: containerRef.current,
        });
        viewRef.current = mountedView;
        reconfigureReadOnlyRef.current = (nextReadOnly: boolean) => {
          if (!mountedView) return;
          mountedView.dispatch({
            effects: readOnlyCompartment.reconfigure(EditorState.readOnly.of(nextReadOnly)),
          });
        };
        setIsLoadingEngine(false);

        if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
          mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
          handleThemeChange = (event: MediaQueryListEvent) => {
            if (!mountedView) return;
            mountedView.dispatch({
              effects: themeCompartment.reconfigure(
                buildEditorTheme(
                  EditorViewCtor,
                  HighlightStyle,
                  defaultHighlightStyle,
                  syntaxHighlighting,
                  event.matches
                )
              ),
            });
          };
          if (typeof mediaQuery.addEventListener === 'function') {
            mediaQuery.addEventListener('change', handleThemeChange);
          }
        }
      } catch {
        if (!cancelled) {
          setUseFallback(true);
          setIsLoadingEngine(false);
        }
      }
    };

    void mountCodeMirror();

    return () => {
      cancelled = true;
      if (mediaQuery && handleThemeChange && typeof mediaQuery.removeEventListener === 'function') {
        mediaQuery.removeEventListener('change', handleThemeChange);
      }
      if (mountedView) {
        mountedView.destroy();
      }
      if (viewRef.current === mountedView) {
        viewRef.current = null;
        reconfigureReadOnlyRef.current = null;
      }
    };
  }, [filePath, useFallback]);

  // Update read-only compartment cleanly without destroying/remounting CodeMirror on save toggles.
  useEffect(() => {
    reconfigureReadOnlyRef.current?.(readOnly);
  }, [readOnly]);

  // Synchronize external document reloads (e.g. "Reload Disk" after conflict) into the mounted EditorView.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const currentDoc = view.state.doc.toString();
    if (currentDoc !== value) {
      view.dispatch({
        changes: { from: 0, to: currentDoc.length, insert: value },
      });
    }
  }, [value]);

  if (useFallback) {
    return (
      <div
        data-testid="inline-codemirror-host"
        data-editor-engine="textarea-fallback"
        style={{
          display: 'flex',
          flexDirection: 'column',
          flex: 1,
          minHeight: 260,
          background: 'var(--bg-surface)',
        }}
      >
        <textarea
          aria-label={`Inline code editor for ${filePath}`}
          data-testid="inline-editor-textarea"
          className="mono"
          readOnly={readOnly}
          spellCheck={false}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
              e.preventDefault();
              e.stopPropagation();
              onSave();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              onCancel();
            }
          }}
          style={{
            flex: 1,
            width: '100%',
            minHeight: 260,
            maxHeight: 560,
            padding: '10px 12px',
            border: 'none',
            outline: 'none',
            resize: 'vertical',
            background: 'var(--bg-surface)',
            color: 'var(--text-primary)',
            fontSize: 12,
            lineHeight: 1.55,
            tabSize: 2,
          }}
        />
      </div>
    );
  }

  return (
    <div
      data-testid="inline-codemirror-host"
      data-editor-engine="codemirror6"
      style={{
        position: 'relative',
        flex: 1,
        minHeight: 260,
        background: 'var(--bg-surface)',
        overflow: 'hidden',
      }}
    >
      {isLoadingEngine && (
        <div
          data-testid="inline-codemirror-loading"
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'var(--bg-surface)',
            color: 'var(--text-muted)',
            fontSize: 12,
            zIndex: 2,
          }}
        >
          Loading CodeMirror 6 ({detectLanguageLabel(filePath)})…
        </div>
      )}
      <div ref={containerRef} style={{ width: '100%', height: '100%', minHeight: 260 }} />
    </div>
  );
}
