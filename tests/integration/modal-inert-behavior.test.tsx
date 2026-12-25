/**
 * Exercises the actual focus hook, not a mocked hook or test-owned inert effect.
 * Background inertness and stacked modal ownership are tracked in #1919;
 * these tests cover the currently implemented keyboard/lifecycle contract.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'jest-axe';
import React from 'react';
import HowItWorksModal from '@/components/HowItWorksModal';
import EmergencyTransferModal from '@/components/Dashboard/EmergencyTransferModal';

// jsdom 29 returns some comma-separated selector lists grouped by selector
// rather than DOM order (buttons before inputs). Browsers guarantee DOM order.
// Minimal reproduction: <button id=a/><input id=b/><button id=c/> queried with
// the hook's list returns a,c,b. Normalize that list only, preserving membership.
const focusSelector = [
  'button:not([disabled])', 'a[href]:not([disabled])', 'input:not([disabled])',
  'select:not([disabled])', 'textarea:not([disabled])', 'details summary',
  '[tabindex]:not([tabindex="-1"]):not([disabled])',
].join(',');
beforeEach(() => {
  const query = HTMLElement.prototype.querySelectorAll;
  vi.spyOn(HTMLElement.prototype, 'querySelectorAll').mockImplementation(function (this: HTMLElement, selector: string) {
    const nodes = query.call(this, selector);
    if (selector !== focusSelector) return nodes;
    const ordered = Array.from(nodes).sort((a, b) =>
      a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
    );
    return Object.assign(ordered, { item: (index: number) => ordered[index] ?? null }) as unknown as NodeListOf<HTMLElement>;
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const modals = [
  { name: 'How it works', Component: HowItWorksModal },
  { name: 'Emergency transfer', Component: EmergencyTransferModal },
];

describe.each(modals)('$name focus integration', ({ Component }) => {
  function Page() {
    const [open, setOpen] = React.useState(false);
    const close = React.useCallback(() => setOpen(false), []);
    return <>
      <button onClick={() => setOpen(true)}>Open modal</button>
      <Component isOpen={open} onClose={close} />
      <button>Background action</button>
    </>;
  }

  it('sets initial focus inside the dialog and restores the opener on Escape', async () => {
    const user = userEvent.setup();
    render(<Page />);
    const opener = screen.getByRole('button', { name: 'Open modal' });
    await user.click(opener);
    const dialog = screen.getByRole('dialog');
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    expect(document.body.style.overflow).toBe('hidden');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(opener).toHaveFocus());
    expect(document.body.style.overflow).toBe('');
  });

  it('wraps Tab and Shift+Tab at the dialog boundaries', async () => {
    const user = userEvent.setup();
    render(<Page />);
    await user.click(screen.getByRole('button', { name: 'Open modal' }));
    const dialog = screen.getByRole('dialog');
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"]):not([disabled])'
    )).filter(el => !el.hasAttribute('aria-hidden'));
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    act(() => last.focus());
    expect(last).toHaveFocus();
    await user.tab();
    expect(first).toHaveFocus();
    await user.tab({ shift: true });
    expect(last).toHaveFocus();
  });

  it('closes on the overlay but not a click inside the content', () => {
    const onClose = vi.fn();
    render(<Component isOpen onClose={onClose} />);
    const dialog = screen.getByRole('dialog');
    fireEvent.mouseDown(dialog.firstElementChild!);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.mouseDown(dialog);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('releases scroll lock and keyboard listeners when unmounted while open', async () => {
    const onClose = vi.fn();
    const { unmount } = render(<Component isOpen onClose={onClose} />);
    unmount();
    expect(document.body.style.overflow).toBe('');
    fireEvent.keyDown(document, { key: 'Escape' });
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('supports repeated open and close cycles', async () => {
    const user = userEvent.setup();
    render(<Page />);
    const opener = screen.getByRole('button', { name: 'Open modal' });
    for (let i = 0; i < 3; i++) {
      await user.click(opener);
      await waitFor(() => expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true));
      await user.keyboard('{Escape}');
      await waitFor(() => expect(opener).toHaveFocus());
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    }
  });
});

it('exposes the How It Works dialog name and has no axe violations', async () => {
  const { container } = render(<HowItWorksModal isOpen onClose={vi.fn()} />);
  expect(screen.getByRole('dialog', { name: 'How It Works' })).toHaveAttribute('aria-modal', 'true');
  expect(await axe(container)).toHaveNoViolations();
});
