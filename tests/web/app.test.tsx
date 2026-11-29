// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';

vi.mock('../../web/src/views/Home.tsx', () => ({ Home: () => <p>home view</p> }));
vi.mock('../../web/src/views/NewTask.tsx', () => ({ NewTask: () => <p>saga view</p> }));
vi.mock('../../web/src/views/TaskView.tsx', () => ({ TaskView: () => <p>task view</p> }));
vi.mock('../../web/src/views/Thor.tsx', () => ({ Thor: () => <p>thor view</p> }));
vi.mock('../../web/src/views/UrdsWell.tsx', () => ({ UrdsWell: () => <p>board view</p> }));
vi.mock('../../web/src/views/Forseti.tsx', () => ({ Forseti: () => <p>forseti view</p> }));
vi.mock('../../web/src/components/CouncilDrawer.tsx', () => ({ COUNCIL_ID: 'c', CouncilDrawer: () => null }));
vi.mock('../../web/src/views/Settings.tsx', () => ({ Settings: () => <p>settings view</p> }));
const { App } = await import('../../web/src/App.tsx');

afterEach(() => { cleanup(); location.hash = ''; });

describe('App navigation', () => {
  it('Nav_NewTaskLink_IsNamedSaga', () => {
    render(<App />);
    expect(screen.getByRole('link', { name: 'Saga' }).getAttribute('href')).toBe('#/new');
    expect(screen.queryByRole('link', { name: /new task/i })).toBeNull();
  });

  it('Nav_OnSagaRoute_MarksSagaLinkCurrent', () => {
    location.hash = '#/new';
    render(<App />);
    expect(screen.getByText('saga view')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Saga' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'Home' }).getAttribute('aria-current')).toBeNull();
  });

  it('Nav_HasThorAndForsetiTabsThatRoute', () => {
    render(<App />);
    expect(screen.getAllByRole('navigation')[0]!.textContent).toBe("HomeUrd's WellSagaThorForsetiSettings");
    cleanup();
    location.hash = '#/thor';
    render(<App />);
    expect(screen.getByText('thor view')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Thor' }).getAttribute('aria-current')).toBe('page');
    cleanup();
    location.hash = '#/forseti';
    render(<App />);
    expect(screen.getByText('forseti view')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Forseti' }).getAttribute('aria-current')).toBe('page');
  });

  it('Brand_Rune_IsHiddenFromAssistiveTech', () => {
    render(<App />);
    expect(screen.getByRole('link', { name: 'Heimdall' })).toBeTruthy();
  });

  it('Nav_UrdsWellTabRoutesToTheBoard', () => {
    location.hash = '#/well';
    render(<App />);
    expect(screen.getByRole('link', { name: "Urd's Well" }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByText('board view')).toBeTruthy();
  });
});
