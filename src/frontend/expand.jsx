import React, { useState } from 'react';
import { Heading, Icon, Inline, Lozenge, Pressable, Stack } from '@forge/react';

/**
 * A section of the admin page that opens and closes on its title (UI Kit has no expand component).
 * Closed by default. Only the body is unmounted while closed: the section component that renders this
 * stays mounted, so its state (unsaved input, loaded data) survives closing. `note` shows next to the
 * title, for example while the section has unsaved changes.
 */
export function Expand({ title, note, space = 'space.100', children }) {
  const [open, setOpen] = useState(false);
  return (
    <Stack space={space}>
      <Pressable onClick={() => setOpen((o) => !o)} backgroundColor="color.background.neutral.subtle" padding="space.0">
        <Inline space="space.100" alignBlock="center">
          <Icon glyph={open ? 'chevron-down' : 'chevron-right'} label={open ? 'Close' : 'Open'} />
          <Heading size="small">{title}</Heading>
          {note && <Lozenge appearance="moved">{note}</Lozenge>}
        </Inline>
      </Pressable>
      {open && children}
    </Stack>
  );
}
