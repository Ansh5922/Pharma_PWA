import { Component, type ErrorInfo, type ReactNode } from 'react';
import { logEvent } from '../../lib/log.ts';

interface Props {
  children: ReactNode;
  /** Shown instead of the whole-app message for a section-level boundary. */
  label?: string;
}
interface State {
  error: Error | null;
}

/** Catches render errors so one broken screen never blanks the app. Data is never touched. */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    logEvent('error', 'ui', `${error.name}: ${error.message}\n${info.componentStack ?? ''}`.slice(0, 2000));
  }

  override render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div role="alert" className="m-4 rounded-lg border border-red-300 bg-red-50 p-4 text-red-900">
        <h2 className="text-lg font-semibold">{this.props.label ?? 'Something went wrong on this screen'}</h2>
        <p className="mt-1 text-sm">
          Your saved data is safe: nothing is written unless you confirm it. The details are in Settings → Logs.
        </p>
        <pre className="mt-2 max-h-40 overflow-auto rounded bg-white/70 p-2 text-xs whitespace-pre-wrap">{error.message}</pre>
        <div className="mt-3 flex gap-2">
          <button type="button" className="btn" onClick={() => this.setState({ error: null })}>
            Try again
          </button>
          <button type="button" className="btn" onClick={() => location.reload()}>
            Reload app
          </button>
        </div>
      </div>
    );
  }
}
