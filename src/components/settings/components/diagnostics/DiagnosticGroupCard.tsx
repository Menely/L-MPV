import type { ReactNode } from "react";

export interface DiagnosticGroupCardProps {
  /** Semantic block header icon. */
  icon: ReactNode;
  /** Localized semantic group title. */
  title: string;
  /** Diagnostic rows inside the block. */
  children: ReactNode;
}

/**
 * Semantic mini-card for system components (unified L-MPV design block).
 */
export function DiagnosticGroupCard({ icon, title, children }: DiagnosticGroupCardProps) {
  return (
    <section className="system-diagnostics__card" aria-label={title}>
      <header className="system-diagnostics__card-head">
        <span className="system-diagnostics__card-icon" aria-hidden="true">
          {icon}
        </span>
        <h4 className="system-diagnostics__card-title">{title}</h4>
      </header>
      <dl className="system-diagnostics__list">{children}</dl>
    </section>
  );
}
