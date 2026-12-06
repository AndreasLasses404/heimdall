import { useId, useState } from 'react';
import type { CSSProperties } from 'react';
import { lifecycleOf } from '../lifecycle.ts';
import type { Lifecycle, LifecycleInput, LifecycleNode, LifecycleStep } from '../lifecycle.ts';
import { PanelHeading, StonePanel } from './ui.tsx';
import { MAX_FIX_ROUNDS } from '../../../src/tasks/types.ts';

/** Per main node: its rune, who is at work, the colour tone it lights in, and the tree's sub-label. */
const NODE_INFO: Record<LifecycleStep, { rune: string; who: string; tone: string; sub: string }> = {
  refining: { rune: 'ᚨ', who: 'Saga', tone: 'saga', sub: 'Saga refines' },
  refinement_review: { rune: 'ᚷ', who: 'You', tone: 'needs', sub: 'your turn' },
  queued: { rune: 'ᛁ', who: 'waits for Thor', tone: 'queued', sub: 'waits for Thor' },
  building: { rune: 'ᚦ', who: 'Thor', tone: 'thor', sub: 'Thor writes the code' },
  reviewing: { rune: 'ᛏ', who: 'PR + Forseti', tone: 'forseti', sub: 'PR + Forseti' },
  approved: { rune: 'ᛉ', who: 'You · merge', tone: 'success', sub: 'awaits your merge' },
  merged: { rune: 'ᛞ', who: 'crown', tone: 'success', sub: 'the crown' },
};

const AWAITING_SUB = 'fix cap · re_refine · stopped · failed · restart';
const HERE = '◆ this task is here';

const cx = (...parts: Array<string | false | undefined>) => parts.filter(Boolean).join(' ');
/** Computed geometry: the only inline style the panel uses. */
const box = (x: number, y: number, w?: number, h?: number): CSSProperties => ({ left: x, top: y, width: w, height: h });

/** The classes shared by a main node in both views: its status, its colour tone, and whether it is lit as needing the owner. */
function nodeClasses(node: LifecycleNode, lc: Lifecycle): string {
  const paused = lc.side === 'paused_budget' && node.status === 'current';
  const needs = node.state === 'refinement_review' || paused;
  return cx(`ygg-status-${node.status}`, `ygg-tone-${NODE_INFO[node.state].tone}`, needs && 'ygg-needs', node.status === 'current' && 'ygg-pulse');
}

function FoldedTrack({ lc }: { lc: Lifecycle }) {
  const awaiting = lc.side === 'awaiting_decision';
  const terminal = lc.side === 'closed' || lc.side === 'discarded';
  const trunk = Math.max(0, lc.reachedIndex) * (100 / lc.nodes.length);
  return (
    <div className="ygg-folded">
      <div className="ygg-track-wrap">
        <div className="ygg-trunk" aria-hidden="true" />
        <div className="ygg-trunk-fill" aria-hidden="true" style={{ width: `${trunk}%` }} />
        <ol className="ygg-nodes">
          {lc.nodes.map((n) => (
            <li key={n.state} className={cx('ygg-node', nodeClasses(n, lc))} aria-current={lc.here === n.state ? 'step' : undefined}>
              <span className="ygg-orb" aria-hidden="true">{NODE_INFO[n.state].rune}</span>
              <span className="ygg-label">{n.label}</span>
              <span className="ygg-who">{NODE_INFO[n.state].who}</span>
            </li>
          ))}
        </ol>
      </div>
      <div className="ygg-below">
        <div className={cx('ygg-fix', lc.fix.active && 'ygg-fix-active')}>
          <div className="ygg-fix-arc" aria-hidden="true" />
          <span className="ygg-fix-text"><span aria-hidden="true">↺</span> fix loop · round {lc.fix.round} of {MAX_FIX_ROUNDS}</span>
        </div>
        <div className="ygg-chips">
          <span className={cx('ygg-chip', awaiting && 'ygg-chip-gold')} aria-current={lc.here === 'awaiting_decision' ? 'step' : undefined}>
            <span className="ygg-chip-rune" aria-hidden="true">ᚾ</span>awaiting_decision
          </span>
          {terminal && (
            <span className="ygg-chip ygg-chip-muted" aria-current={lc.here === lc.side ? 'step' : undefined}>
              {lc.side === 'closed' ? 'closed · PR closed on GitHub' : 'discarded'}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

/** Where each main node sits in the whole tree: the crown at the top, Saga at the roots. */
const treeY = (i: number, count: number) => 10 + 80 * (count - 1 - i);
const TREE_BOTTOM = 516;

function WholeTree({ lc }: { lc: Lifecycle }) {
  const awaiting = lc.side === 'awaiting_decision';
  const paused = lc.side === 'paused_budget';
  const count = lc.nodes.length;
  const litTop = lc.reachedIndex >= 0 ? treeY(lc.reachedIndex, count) + 26 : undefined;
  const gold = (on: boolean) => cx('ygg-line', on && 'ygg-line-gold');
  const side = (state: 'awaiting_decision' | 'paused_budget', rune: string, sub: string, rect: CSSProperties) => {
    const on = lc.side === state;
    return (
      <div className={cx('ygg-tnode', 'ygg-needs', on ? 'ygg-status-current ygg-pulse' : 'ygg-status-todo')} style={rect}
        aria-current={on && lc.here === state ? 'step' : undefined}>
        <span className="ygg-trune" aria-hidden="true">{rune}</span>
        <span className="ygg-ttext">
          <span className="ygg-tstate">{state}</span>
          <span className="ygg-tsub">{on ? HERE : sub}</span>
        </span>
      </div>
    );
  };
  return (
    <div className="ygg-tree">
      <div className="ygg-crown-glow" aria-hidden="true" style={box(300, 0, 200, 72)} />
      <div className="ygg-tree-trunk" aria-hidden="true" style={box(394, 36, 12, 480)} />
      {litTop !== undefined && <div className="ygg-tree-lit" aria-hidden="true" style={box(398, litTop, 4, TREE_BOTTOM - litTop)} />}
      <div className={cx('ygg-fix-bracket', lc.fix.active && 'ygg-fix-active')} aria-hidden="true" style={box(240, 196, 60, 80)} />
      <div className={cx('ygg-fix-note', lc.fix.active && 'ygg-fix-active')} style={box(70, 228, 160)}>↺ fix · round {lc.fix.round} of {MAX_FIX_ROUNDS}</div>
      <div className={gold(awaiting)} aria-hidden="true" style={box(500, 195, 140, 2)} />
      <div className={gold(paused)} aria-hidden="true" style={box(500, 275, 40, 2)} />
      <div className={gold(awaiting)} aria-hidden="true" style={box(749, 232, 2, 284)} />
      <div className={gold(awaiting)} aria-hidden="true" style={box(500, 355, 250, 2)} />
      <div className={gold(awaiting)} aria-hidden="true" style={box(500, 515, 250, 2)} />
      <div className={cx('ygg-return', awaiting && 'ygg-return-gold')} style={box(540, 330, 200)}>you send it to Thor</div>
      <div className={cx('ygg-return', awaiting && 'ygg-return-gold')} style={box(540, 490, 200)}>you send it back to Saga</div>
      <div className={cx('ygg-branch', awaiting && 'ygg-return-gold')} style={box(520, 170, 120)}>2 fixes · re_refine</div>
      {lc.nodes.map((n, i) => {
        const here = n.status === 'current';
        return (
          <div key={n.state} className={cx('ygg-tnode', nodeClasses(n, lc))} style={box(300, treeY(i, count), 200, 52)}
            aria-current={lc.here === n.state ? 'step' : undefined}>
            <span className="ygg-trune" aria-hidden="true">{NODE_INFO[n.state].rune}</span>
            <span className="ygg-ttext">
              <span className="ygg-tstate">{n.state}</span>
              <span className="ygg-tsub">{here ? HERE : NODE_INFO[n.state].sub}</span>
            </span>
          </div>
        );
      })}
      {side('awaiting_decision', 'ᚾ', AWAITING_SUB, box(640, 160, 230, 72))}
      {side('paused_budget', 'ᚠ', 'raise or stop', box(540, 250, 150, 52))}
      <div className="ygg-terminal" style={box(0, 10, 220)}>
        <span className="ygg-terminal-title">TERMINAL</span><br />
        <span className={cx(lc.here === 'merged' &&'ygg-terminal-on')}>merged</span>
        {' · '}
        <span className={cx(lc.side === 'closed' && 'ygg-terminal-on')} aria-current={lc.here === 'closed' ? 'step' : undefined}>closed on GitHub</span>
        {' · '}
        <span className={cx(lc.side === 'discarded' && 'ygg-terminal-on')} aria-current={lc.here === 'discarded' ? 'step' : undefined}>discarded</span>
      </div>
      <div className="ygg-legend" style={box(0, 370, 230)}>
        <span className="ygg-legend-item"><span className="ygg-dot ygg-dot-done" aria-hidden="true" />path this task has taken</span>
        <span className="ygg-legend-item"><span className="ygg-dot ygg-dot-gold" aria-hidden="true" />gold: you decide here</span>
        <span className="ygg-legend-item"><span className="ygg-dot ygg-dot-todo" aria-hidden="true" />not reached yet</span>
      </div>
      <div className="ygg-well" style={box(300, 552, 200)}><span aria-hidden="true">ᛚ</span> Urd's Well · the roots</div>
    </div>
  );
}

/** The Yggdrasil lifecycle panel: a folded track by default, the whole tree on request. Derived purely from the task's own fields. */
export function Yggdrasil({ task }: { task: LifecycleInput }) {
  const [expanded, setExpanded] = useState(false);
  const viewId = useId();
  const lc = lifecycleOf(task);
  return (
    <StonePanel className="ygg-panel" aria-label="Task lifecycle">
      <div className="panel-head ygg-head">
        <PanelHeading rune="ᛉ" runeClassName="tone-success">Yggdrasil</PanelHeading>
        <span className="ygg-sub">roots to crown · the path every task climbs</span>
        <button type="button" className="ygg-toggle" aria-expanded={expanded} aria-controls={viewId} onClick={() => setExpanded((v) => !v)}>
          {expanded ? 'Fold the tree' : 'Show the whole tree'} <span aria-hidden="true">{expanded ? '▴' : '▾'}</span>
        </button>
      </div>
      <div id={viewId}>{expanded ? <WholeTree lc={lc} /> : <FoldedTrack lc={lc} />}</div>
    </StonePanel>
  );
}
