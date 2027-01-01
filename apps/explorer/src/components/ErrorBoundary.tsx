import { Component, type ReactNode } from "react";

interface Props {
  /** What failed, such as "This view". */
  what: string;
  /** When one of these changes (another object, an undone edit), the content is drawn again. */
  retry: unknown[];
  children: ReactNode;
}

/** Keeps an error inside the part of the page that raised it, so the toolbar, Undo and Save stay usable. */
export class ErrorBoundary extends Component<Props, { error?: unknown }> {
  state: { error?: unknown } = {};

  static getDerivedStateFromError(error: unknown) {
    return { error: error ?? "Unknown error" };
  }

  componentDidUpdate(previous: Props) {
    if (this.state.error !== undefined && this.props.retry.some((v, i) => v !== previous.retry[i])) this.setState({ error: undefined });
  }

  render() {
    const { error } = this.state;
    if (error === undefined) return this.props.children;
    return (
      <div className="crash" role="alert">
        <p>{this.props.what} could not be shown. Your unsaved changes are kept. If an edit caused this, undo it.</p>
        <pre>{error instanceof Error ? error.message : String(error)}</pre>
        <button className="btn" onClick={() => this.setState({ error: undefined })}>
          Try again
        </button>
      </div>
    );
  }
}
