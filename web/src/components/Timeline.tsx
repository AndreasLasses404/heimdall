import type { Verdict } from '../../../src/tasks/types.ts';
import type { Transition } from '../api.ts';

export function Timeline({ transitions, verdict }: { transitions: Transition[]; verdict?: Verdict }) {
  return (
    <section className="panel">
      <h3>Timeline</h3>
      <ol className="timeline">
        {transitions.map((t, i) => (
          <li key={i}>
            <span className="muted">{new Date(t.ts).toLocaleString()}</span> {t.event}{' '}
            <span className="muted">{t.fromState ?? 'start'} {'->'} {t.toState}</span>
          </li>
        ))}
      </ol>
      {verdict && (
        <div className="verdict">
          <strong>Forseti: {verdict.verdict}</strong> - {verdict.summary}
          <ul>
            {verdict.findings.map((f, i) => (
              <li key={i}>
                <span className={`badge sev-${f.severity}`}>{f.severity}</span>{' '}
                {f.file ? `${f.file}${f.line ? `:${f.line}` : ''} - ` : ''}{f.explanation}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
