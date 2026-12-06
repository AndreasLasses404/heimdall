import type { ReactNode } from 'react';
import { PanelHeading, StonePanel } from './ui.tsx';

/** The props that tie a control to its setting's title and description. */
export type SettingControl = { id: string; 'aria-describedby'?: string };

/** One setting: a title, an optional short description, and the control, which renders with the given ids. */
export function Setting({ id, title, help, children }: {
  id: string; title: string; help?: string; children: (control: SettingControl) => ReactNode;
}) {
  const helpId = `${id}-help`;
  return (
    <div className="setting">
      <label htmlFor={id} className="setting-title">{title}</label>
      {help && <p id={helpId} className="setting-help muted">{help}</p>}
      {children(help ? { id, 'aria-describedby': helpId } : { id })}
    </div>
  );
}

/** A panel of settings with a title and a description for the group as a whole. */
export function SettingGroup({ id, title, help, children }: { id: string; title: string; help: string; children: ReactNode }) {
  return (
    <StonePanel className="setting-group" role="group" aria-labelledby={`${id}-title`} aria-describedby={`${id}-help`}>
      <PanelHeading id={`${id}-title`}>{title}</PanelHeading>
      <p id={`${id}-help`} className="setting-help muted">{help}</p>
      {children}
    </StonePanel>
  );
}
