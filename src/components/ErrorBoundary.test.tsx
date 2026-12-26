import { afterEach, describe, expect, it, mock } from 'bun:test';
import { Window } from 'happy-dom';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { ErrorBoundary } from './ErrorBoundary';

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
      expect(view.getByText(/SQLite review annotations/)).toBeTruthy();

      view.rerender(
        <ErrorBoundary onReload={onReload}>
          <Crasher shouldThrow={false} />
        </ErrorBoundary>
      );
      fireEvent.click(view.getByRole('button', { name: 'Reload Workbench' }));

      expect(onReload).toHaveBeenCalledTimes(1);
      expect(view.getByTestId('healthy-child')).toBeTruthy();
    } finally {
      console.error = originalError;
    }
  });
});
