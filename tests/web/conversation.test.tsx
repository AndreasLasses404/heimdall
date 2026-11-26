// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { Conversation } from '../../web/src/components/Conversation.tsx';
import type { ConversationEntry } from '../../src/tasks/types.ts';

describe('Conversation', () => {
  afterEach(cleanup);
  it('renders owner messages and Saga findings, questions and refined task', () => {
    const entries: ConversationEntry[] = [
      { role: 'owner', text: 'add a widget', ts: 't' },
      { role: 'saga', ts: 't', reply: {
        findings: 'The repo has no widget module', questions: ['Which framework?', 'Need tests?'],
        refinedTask: { title: 'Add widget', goal: 'g', context: 'c', acceptanceCriteria: ['works'], outOfScope: [], notesForThor: '' },
      } },
    ];
    render(<Conversation entries={entries} />);
    expect(screen.getByTestId('owner-msg').textContent).toBe('add a widget');
    expect(screen.getByText('The repo has no widget module')).toBeTruthy();
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(expect.arrayContaining(['Which framework?', 'Need tests?']));
    expect(screen.getByText(/Refined task: Add widget/)).toBeTruthy();
  });
});
