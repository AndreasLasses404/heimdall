import type { ButtonHTMLAttributes, CSSProperties, HTMLAttributes, ReactNode } from 'react';

/** Shared UI primitives for the stone theme. Thin wrappers over the classes in styles.css. */

const cx = (...parts: Array<string | false | undefined>) => parts.filter(Boolean).join(' ');

/** A stone panel. */
export function StonePanel({ className, ...rest }: HTMLAttributes<HTMLElement>) {
  return <section {...rest} className={cx('panel', className)} />;
}

/** The glowing gold 'Needs you' panel. */
export function NeedsYouPanel({ className, ...rest }: HTMLAttributes<HTMLElement>) {
  return <section {...rest} className={cx('panel', 'needs-you', className)} />;
}

/** A panel heading in Cinzel capitals, with an optional decorative rune (hidden from assistive tech). */
export function PanelHeading({ level = 2, rune, runeClassName, children, className, ...rest }: HTMLAttributes<HTMLHeadingElement> & { level?: 2 | 3; rune?: string; runeClassName?: string }) {
  const Tag = level === 3 ? 'h3' : 'h2';
  return (
    <Tag {...rest} className={cx('panel-heading', className)}>
      {rune && <span className={cx('panel-heading-rune', runeClassName)} aria-hidden="true">{rune}</span>}
      {children}
    </Tag>
  );
}

/** A task state, in mono gold. */
export function StateBadge({ children }: { children: ReactNode }) {
  return <span className="badge state">{children}</span>;
}

export type Verdict = 'approve' | 'fix' | 're_refine';

/** A reviewer verdict: success for approve, warning for fix, the Mímir colour for re_refine. */
export function VerdictBadge({ verdict, children }: { verdict: Verdict; children?: ReactNode }) {
  return <span className={`badge verdict-${verdict}`}>{children ?? verdict}</span>;
}

export type Severity = 'blocker' | 'major' | 'minor';

/** A finding severity. */
export function SeverityBadge({ severity, children }: { severity: Severity; children?: ReactNode }) {
  return <span className={`badge sev-${severity}`}>{children ?? severity}</span>;
}

/** A repository name in a mono bordered tag. */
export function RepoTag({ children }: { children: ReactNode }) {
  return <span className="repo-tag">{children}</span>;
}

/** The gold primary button. */
export function PrimaryButton({ className, type = 'button', ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type={type} {...rest} className={cx('primary', className)} />;
}

/** The red danger button. */
export function DangerButton({ className, type = 'button', ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type={type} {...rest} className={cx('danger', className)} />;
}

/** An inset meter bar filled to `value` percent. Extra props (aria-label, data-*) land on the role="meter" element. */
export function Meter({ value, className, fillClassName, ...rest }: HTMLAttributes<HTMLDivElement> & { value: number; fillClassName?: string; 'data-status'?: string }) {
  const style: CSSProperties = { width: `${value}%` };
  return (
    <div role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} {...rest} className={cx('meter', className)}>
      <div className={cx('meter-fill', fillClassName)} style={style} />
    </div>
  );
}

/** A pulsing dot for a live run. Decorative. */
export function RunningDot() {
  return <span className="running-dot" aria-hidden="true" />;
}

export type TileTone = 'eitri' | 'forseti' | 'heimdall' | 'muted';

/** A page title: a decorative rune tile (hidden from assistive tech) beside the h1 and a one-line tagline. */
export function PageTitle({ rune, tone, title, tagline }: { rune: string; tone: TileTone; title: ReactNode; tagline: ReactNode }) {
  return (
    <header className="page-title">
      <div className={`page-tile stone tone-tile-${tone}`} aria-hidden="true">{rune}</div>
      <div>
        <h1>{title}</h1>
        <p className="muted">{tagline}</p>
      </div>
    </header>
  );
}
