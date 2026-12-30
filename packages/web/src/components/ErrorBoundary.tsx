import { Component, type ErrorInfo, type ReactNode } from "react";
import { resolveLocale, translate, type ResolvedLocale } from "../i18n";

interface ErrorBoundaryProps {
  children: ReactNode;
  locale?: ResolvedLocale;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = {
    hasError: false,
    error: null,
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("[Myon ErrorBoundary]", error, info.componentStack);
  }

  private handleRetry = () => {
    this.setState({ hasError: false, error: null });
    this.props.onReset?.();
  };

  private handleReload = () => {
    window.location.reload();
  };

  override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const docLang = typeof document !== "undefined" ? document.documentElement.lang : undefined;
    const locale: ResolvedLocale =
      this.props.locale ?? resolveLocale("auto", docLang || undefined);
    const t = (key: Parameters<typeof translate>[1]) => translate(locale, key);
    const message = this.state.error?.message || t("error.unknownRender");

    return (
      <div
        role="alert"
        style={{
          minHeight: "100vh",
          display: "grid",
          placeItems: "center",
          padding: 24,
          background: "var(--bg, var(--canvas))",
          color: "var(--ink)",
        }}
      >
        <div
          style={{
            width: "min(440px, 100%)",
            background: "var(--surface)",
            border: "1px solid var(--line)",
            borderRadius: "var(--r-lg, 16px)",
            boxShadow: "var(--shadow-card)",
            padding: 24,
            display: "flex",
            flexDirection: "column",
            gap: 14,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span className="beacon danger" aria-hidden="true" />
            <h2 style={{ margin: 0, fontSize: 16, fontWeight: 620, color: "var(--ink)" }}>
              {t("error.boundaryTitle")}
            </h2>
          </div>

          <p style={{ margin: 0, fontSize: 13, lineHeight: 1.55, color: "var(--muted)" }}>
            {t("error.boundaryDesc")}
          </p>

          <div
            className="mono"
            style={{
              fontSize: 12,
              lineHeight: 1.5,
              padding: "10px 12px",
              borderRadius: "var(--r-sm, 8px)",
              background: "var(--danger-bg)",
              border: "1px solid var(--danger-ring)",
              color: "var(--danger)",
              wordBreak: "break-word",
            }}
          >
            {message}
          </div>

          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
            <button type="button" className="btn" onClick={this.handleReload}>
              {t("error.reloadPage")}
            </button>
            <button type="button" className="btn primary" onClick={this.handleRetry}>
              {t("common.retry")}
            </button>
          </div>
        </div>
      </div>
    );
  }
}
