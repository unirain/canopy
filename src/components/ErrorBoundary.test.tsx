import { afterEach, describe, expect, it, mock } from 'bun:test';
import { Window } from 'happy-dom';

if (typeof document === 'undefined') {
  const win = new Window();
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    navigator: win.navigator,
    HTMLElement: win.HTMLElement,
    Node: win.Node,
    Event: win.Event,
    MouseEvent: win.MouseEvent,
  });
}

// React DOM detects input support when imported, after the test window exists.
const { cleanup, fireEvent, render } = await import('@testing-library/react');
const { ErrorBoundary } = await import('./ErrorBoundary');

afterEach(() => {
  cleanup();
});

function Crasher({ shouldThrow }: { shouldThrow: boolean }) {
  if (shouldThrow) {
    throw new Error('Synthetic render failure');
  }
  return <div data-testid="healthy-child">Workbench OK</div>;
}

describe('ErrorBoundary (OBS-003)', () => {
  it('catches render errors and recovers via Reload without losing state', () => {
    const originalError = console.error;
    console.error = mock(() => {});
    const onReload = mock(() => {});
    try {
      const view = render(
        <ErrorBoundary onReload={onReload}>
          <Crasher shouldThrow={true} />
        </ErrorBoundary>
      );

      expect(view.getByTestId('error-boundary-fallback')).toBeTruthy();
      expect(view.getByText(/Synthetic render failure/)).toBeTruthy();
      expect(view.getByText(/批注、审阅进度/)).toBeTruthy();

      view.rerender(
        <ErrorBoundary onReload={onReload}>
          <Crasher shouldThrow={false} />
        </ErrorBoundary>
      );
      fireEvent.click(view.getByRole('button', { name: '重新载入工作台' }));

      expect(onReload).toHaveBeenCalledTimes(1);
      expect(view.getByTestId('healthy-child')).toBeTruthy();
    } finally {
      console.error = originalError;
    }
  });
});
