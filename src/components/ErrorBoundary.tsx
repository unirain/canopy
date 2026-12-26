
import React from 'react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  onReload?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'Unexpected rendering error',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[wa-diff] UI ErrorBoundary caught exception:', error, info.componentStack);
  }

  handleReload = (): void => {
    this.setState({ hasError: false, errorMessage: '' });
    if (this.props.onReload) {
      this.props.onReload();
    } else if (typeof window !== 'undefined' && window.location) {
      window.location.reload();
    }
  };

  render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          data-testid="error-boundary-fallback"
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            height: '100vh',
            padding: 24,
            gap: 12,
            background: 'var(--bg-app)',
            color: 'var(--text-primary)',
          }}
        >
          <h2 style={{ margin: 0 }}>wa-diff encountered a rendering error</h2>
          <p style={{ margin: 0, color: 'var(--text-secondary)', maxWidth: 520, textAlign: 'center' }}>
            Your SQLite review annotations, Viewed progress, and Git repositories on disk remain safely preserved.
          </p>
          <pre
            className="mono"
            style={{
              padding: 12,
              borderRadius: 6,
              background: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
              maxWidth: 640,
              overflow: 'auto',
            }}
          >
            {this.state.errorMessage}
          </pre>
          <button type="button" className="btn btn-primary" onClick={this.handleReload}>
            Reload Workbench
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
