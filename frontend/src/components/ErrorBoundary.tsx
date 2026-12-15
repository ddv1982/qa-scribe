import { Component, type ErrorInfo, type ReactNode } from 'react'

type ErrorBoundaryProps = {
  children: ReactNode
}

type ErrorBoundaryState = {
  error: Error | null
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error }
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Error is rendered in the fallback UI so users can recover without a blank webview.
  }

  override render() {
    if (!this.state.error) return this.props.children
    return (
      <main className="app-error-boundary" role="alert">
        <h1>Something went wrong</h1>
        <p>{this.state.error.message || 'An unexpected rendering error occurred.'}</p>
        <div className="app-error-boundary-actions">
          <button type="button" onClick={() => this.setState({ error: null })}>
            Try again
          </button>
          <button type="button" onClick={() => window.location.reload()}>
            Reload QA Scribe
          </button>
        </div>
      </main>
    )
  }
}
