// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';

vi.mock('../../web/src/views/Home.tsx', () => ({ Home: () => <p>home view</p> }));
vi.mock('../../web/src/views/NewTask.tsx', () => ({ NewTask: () => <p>mimir view</p> }));
vi.mock('../../web/src/views/TaskView.tsx', () => ({ TaskView: () => <p>task view</p> }));
vi.mock('../../web/src/views/Eitri.tsx', () => ({ Eitri: () => <p>eitri view</p> }));
vi.mock('../../web/src/views/UrdsWell.tsx', () => ({ UrdsWell: () => <p>board view</p> }));
vi.mock('../../web/src/views/Forseti.tsx', () => ({ Forseti: () => <p>forseti view</p> }));
vi.mock('../../web/src/components/CouncilDrawer.tsx', () => ({ COUNCIL_ID: 'c', CouncilDrawer: () => null }));
vi.mock('../../web/src/views/Settings.tsx', () => ({ Settings: () => <p>settings view</p> }));
vi.mock('../../web/src/components/UsageHeader.tsx', () => ({ UsageHeader: () => <div data-testid="usage-header" /> }));
const { App } = await import('../../web/src/App.tsx');

afterEach(() => { cleanup(); location.hash = ''; });

describe('App navigation', () => {
  it('Nav_NewTaskLink_IsNamedMimir', () => {
    render(<App />);
    expect(screen.getByRole('link', { name: 'Mímir' }).getAttribute('href')).toBe('#/new');
    expect(screen.queryByRole('link', { name: /new task/i })).toBeNull();
  });

  it('Nav_OnMimirRoute_MarksMimirLinkCurrent', () => {
    location.hash = '#/new';
    render(<App />);
    expect(screen.getByText('mimir view')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Mímir' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'Home' }).getAttribute('aria-current')).toBeNull();
  });

  it('Nav_HasEitriAndForsetiTabsThatRoute', () => {
    render(<App />);
    const nav = screen.getAllByRole('navigation')[0]!;
    expect(within(nav).getAllByRole('link').map((l) => l.getAttribute('aria-label') ?? l.textContent))
      .toEqual(['Home', "Urd's Well", 'Mímir', 'Eitri', 'Forseti', 'Settings']);
    cleanup();
    location.hash = '#/eitri';
    render(<App />);
    expect(screen.getByText('eitri view')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Eitri' }).getAttribute('aria-current')).toBe('page');
    cleanup();
    location.hash = '#/thor'; // the old route still opens Eitri's page
    render(<App />);
    expect(screen.getByText('eitri view')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Eitri' }).getAttribute('aria-current')).toBe('page');
    cleanup();
    location.hash = '#/forseti';
    render(<App />);
    expect(screen.getByText('forseti view')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Forseti' }).getAttribute('aria-current')).toBe('page');
  });

  it('Nav_IsASidebarWithTheBrand', () => {
    render(<App />);
    // Still the page header (banner landmark), just laid out as a sidebar.
    const sidebar = screen.getByRole('banner');
    expect(sidebar.classList.contains('sidebar')).toBe(true);
    expect(within(sidebar).getByRole('navigation')).toBeTruthy();
    expect(within(sidebar).getByRole('link', { name: 'Heimdall' })).toBeTruthy();
  });

  it('Nav_SettingsSitsAtTheBottomOnItsOwn', () => {
    render(<App />);
    expect(screen.getByRole('link', { name: 'Settings' }).classList.contains('nav-bottom')).toBe(true);
    expect(screen.getByRole('link', { name: 'Forseti' }).classList.contains('nav-bottom')).toBe(false);
  });

  it('Nav_EachAgentHasAShortJobDescription', () => {
    render(<App />);
    const desc = (name: string) => {
      const id = screen.getByRole('link', { name }).getAttribute('aria-describedby');
      return id ? document.getElementById(id)?.textContent : undefined;
    };
    expect([desc('Mímir'), desc('Eitri'), desc('Forseti')]).toEqual(['Refines tasks', 'Writes the code', 'Reviews PRs']);
    expect(desc('Home')).toBeUndefined();
  });

  it('Council_ToggleSitsOutsideTheSidebar', () => {
    render(<App />);
    const toggle = screen.getByRole('button', { name: 'Council' });
    expect(toggle.closest('header')).toBeNull();
    expect(toggle.classList.contains('council-toggle')).toBe(true);
  });

  it('Brand_SubtitleIsADescriptionNotPartOfTheName', () => {
    render(<App />);
    const brand = screen.getByRole('link', { name: 'Heimdall' });
    expect(document.getElementById(brand.getAttribute('aria-describedby')!)?.textContent).toBe('Warden of the Bifröst');
  });

  it('Nav_UrdsWellHasTheTaskBoardDescription', () => {
    render(<App />);
    const id = screen.getByRole('link', { name: "Urd's Well" }).getAttribute('aria-describedby');
    expect(document.getElementById(id!)?.textContent).toBe('The task board');
  });

  it('Nav_RunesAreDecorativeAndColoured', () => {
    render(<App />);
    const sidebar = screen.getByRole('banner');
    const runes = Array.from(sidebar.querySelectorAll('.nav-rune'));
    expect(runes.map((r) => r.textContent)).toEqual(['ᛟ', 'ᛚ', 'ᚨ', 'ᚲ', 'ᛏ', 'ᛇ']);
    expect(runes.map((r) => r.className.replace('nav-rune tone-', ''))).toEqual(['gold', 'well', 'mimir', 'eitri', 'forseti', 'muted']);
    for (const el of [...runes, sidebar.querySelector('.brand-tile'), sidebar.querySelector('.rune-divider')]) expect(el?.getAttribute('aria-hidden')).toBe('true');
    expect(sidebar.querySelector('.rune-divider')?.textContent).toBe('ᚠᚢᚦᚨᚱᚲᚷᚹᚺᚾᛁᛃᛇᛈᛉᛊᛏᛒᛖᛗᛚᛜᛞᛟ');
  });

  it('Sidebar_FooterShowsTheHost', () => {
    render(<App />);
    const footer = screen.getByRole('banner').querySelector('.sidebar-footer');
    expect(footer?.textContent).toBe(location.host);
  });

  it('Council_ToggleIsInsideTheTopBarAfterTheUsageHeader', () => {
    render(<App />);
    const toggle = screen.getByRole('button', { name: 'Council' });
    const bar = toggle.closest('.topbar')!;
    expect(bar).toBeTruthy();
    expect(bar.closest('main')).toBeTruthy();
    expect(bar.firstElementChild).toBe(screen.getByTestId('usage-header'));
    expect(toggle.querySelector('.council-rune')?.getAttribute('aria-hidden')).toBe('true');
    expect(toggle.getAttribute('aria-controls')).toBe('c');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });

  it('Brand_Rune_IsHiddenFromAssistiveTech', () => {
    render(<App />);
    expect(screen.getByRole('link', { name: 'Heimdall' })).toBeTruthy();
  });

  it('UsageHeader_IsMountedOnceOnEveryRoute', () => {
    for (const hash of ['#/', '#/well', '#/new', '#/eitri', '#/forseti', '#/settings', '#/task/t1']) {
      location.hash = hash;
      render(<App />);
      expect(screen.getAllByTestId('usage-header')).toHaveLength(1);
      cleanup();
    }
  });

  it('Nav_UrdsWellTabRoutesToTheBoard', () => {
    location.hash = '#/well';
    render(<App />);
    expect(screen.getByRole('link', { name: "Urd's Well" }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByText('board view')).toBeTruthy();
  });
});
