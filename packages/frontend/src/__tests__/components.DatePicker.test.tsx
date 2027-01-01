import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, cleanup } from '@testing-library/react';
import { useState } from 'react';
import type { DateFormat } from '../lib/dateFormat';
import { useHotkey } from '../hooks/useHotkey';

// The settings the picker sees; each test sets what it needs.
let fmt: DateFormat = { locale: 'en-US', firstDay: 0, hour12: true, timeZone: 'America/New_York' };
let mobile = false;
vi.mock('../hooks/useDateFormat.js', () => ({ useDateFormat: () => fmt }));
vi.mock('../hooks/useIsMobile.js', () => ({ useIsMobile: () => mobile }));

const { DateInput, DateTimeInput } = await import('../components/DatePicker');

/** A field wired to state, so commits show up the way they do in a form. */
function Harness({
  kind,
  initial,
  onChange,
  required,
}: {
  kind: 'date' | 'datetime';
  initial: string;
  onChange: (v: string) => void;
  required?: boolean;
}) {
  const [value, setValue] = useState(initial);
  const Field = kind === 'date' ? DateInput : DateTimeInput;
  return (
    <Field
      aria-label="Start"
      value={value}
      required={required}
      onChange={(v) => {
        setValue(v);
        onChange(v);
      }}
    />
  );
}

function openPicker() {
  fireEvent.click(screen.getByRole('button', { name: 'Choose start date' }));
  return screen.getByRole('dialog', { name: 'Choose start date' });
}

beforeEach(() => {
  fmt = { locale: 'en-US', firstDay: 0, hour12: true, timeZone: 'America/New_York' };
  mobile = false;
});
afterEach(cleanup);

describe('DateInput', () => {
  it('commits a typed date in the locale order on blur', () => {
    const onChange = vi.fn();
    render(<Harness kind="date" initial="2026-12-22" onChange={onChange} />);
    const input = screen.getByRole('textbox', { name: 'Start' });
    expect(input).toHaveValue('12/22/2026');

    fireEvent.change(input, { target: { value: '3/4/2027' } });
    expect(onChange).not.toHaveBeenCalled(); // nothing until the edit is done
    fireEvent.blur(input);
    expect(onChange).toHaveBeenLastCalledWith('2027-03-04');
    expect(input).toHaveValue('03/04/2027');
  });

  it('puts the last date back when the text is not a date', () => {
    const onChange = vi.fn();
    render(<Harness kind="date" initial="2026-12-22" onChange={onChange} />);
    const input = screen.getByRole('textbox', { name: 'Start' });
    fireEvent.change(input, { target: { value: '2/30/2026' } });
    fireEvent.blur(input);
    expect(onChange).not.toHaveBeenCalled();
    expect(input).toHaveValue('12/22/2026');
  });

  it('clears an optional field but not a required one', () => {
    const optional = vi.fn();
    render(<Harness kind="date" initial="2026-12-22" onChange={optional} />);
    const input = screen.getByRole('textbox', { name: 'Start' });
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.blur(input);
    expect(optional).toHaveBeenLastCalledWith('');
    cleanup();

    const req = vi.fn();
    render(<Harness kind="date" initial="2026-12-22" onChange={req} required />);
    const reqInput = screen.getByRole('textbox', { name: 'Start' });
    fireEvent.change(reqInput, { target: { value: '' } });
    fireEvent.blur(reqInput);
    expect(req).not.toHaveBeenCalled();
    expect(reqInput).toHaveValue('12/22/2026');
  });

  it('starts the grid on the chosen first day', () => {
    fmt = { locale: 'en-US', firstDay: 1, hour12: true, timeZone: 'America/New_York' };
    render(<Harness kind="date" initial="2026-12-22" onChange={vi.fn()} />);
    const dialog = openPicker();
    const headers = within(dialog)
      .getAllByRole('columnheader')
      .map((h) => h.textContent);
    expect(headers).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    // December 2026 starts on a Tuesday: Monday Nov 30 leads the first row.
    const firstRow = within(dialog).getAllByRole('row')[1]!;
    expect(within(firstRow).getAllByRole('button')[0]).toHaveAccessibleName(
      'Monday, November 30, 2026',
    );
  });

  it('starts the grid on Sunday or Saturday when chosen', () => {
    for (const [firstDay, first] of [
      [0, 'Sun'],
      [6, 'Sat'],
    ] as const) {
      fmt = { locale: 'en-US', firstDay, hour12: true, timeZone: 'America/New_York' };
      render(<Harness kind="date" initial="2026-12-22" onChange={vi.fn()} />);
      const dialog = openPicker();
      expect(within(dialog).getAllByRole('columnheader')[0]).toHaveTextContent(first);
      cleanup();
    }
  });

  it('moves by keyboard and picks with Enter', () => {
    const onChange = vi.fn();
    render(<Harness kind="date" initial="2026-12-22" onChange={onChange} />);
    const dialog = openPicker();
    const selected = within(dialog).getByRole('button', { name: 'Tuesday, December 22, 2026' });
    expect(selected).toHaveFocus();

    fireEvent.keyDown(selected, { key: 'ArrowDown' });
    const nextWeek = within(dialog).getByRole('button', { name: 'Tuesday, December 29, 2026' });
    expect(nextWeek).toHaveFocus();

    fireEvent.keyDown(nextWeek, { key: 'PageDown' });
    const nextMonth = within(dialog).getByRole('button', { name: 'Friday, January 29, 2027' });
    expect(nextMonth).toHaveFocus();

    fireEvent.click(nextMonth);
    expect(onChange).toHaveBeenLastCalledWith('2027-01-29');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose start date' })).toHaveFocus();
  });

  it('Home and End follow the chosen first day', () => {
    fmt = { locale: 'en-US', firstDay: 1, hour12: true, timeZone: 'America/New_York' };
    render(<Harness kind="date" initial="2026-12-23" onChange={vi.fn()} />);
    const dialog = openPicker();
    const wed = within(dialog).getByRole('button', { name: 'Wednesday, December 23, 2026' });
    fireEvent.keyDown(wed, { key: 'Home' });
    expect(within(dialog).getByRole('button', { name: 'Monday, December 21, 2026' })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(within(dialog).getByRole('button', { name: 'Sunday, December 27, 2026' })).toHaveFocus();
  });

  it('Escape closes only the picker, not the modal underneath', () => {
    const modalEscape = vi.fn();
    function Modal() {
      useHotkey('Escape', modalEscape, { skipWhenEditable: false });
      return <Harness kind="date" initial="2026-12-22" onChange={vi.fn()} />;
    }
    render(<Modal />);
    const dialog = openPicker();
    fireEvent.keyDown(within(dialog).getByRole('button', { name: 'Tuesday, December 22, 2026' }), {
      key: 'Escape',
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(modalEscape).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Choose start date' })).toHaveFocus();
  });

  it('picks a year from a short list, not a window-tall native menu', () => {
    render(<Harness kind="date" initial="2026-12-22" onChange={vi.fn()} />);
    const dialog = openPicker();
    expect(within(dialog).queryByRole('listbox', { name: 'Year' })).not.toBeInTheDocument();
    const year = within(dialog).getByRole('combobox', { name: 'Year' });
    expect(year.tagName).toBe('BUTTON');
    expect(year).toHaveTextContent('2026');

    fireEvent.click(year);
    const list = within(dialog).getByRole('listbox', { name: 'Year' });
    expect(within(list).getByRole('option', { name: '2026' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    fireEvent.click(within(list).getByRole('option', { name: '1985' }));

    expect(within(dialog).queryByRole('listbox')).not.toBeInTheDocument();
    expect(year).toHaveTextContent('1985');
    expect(within(dialog).getByRole('grid')).toHaveAccessibleName('December 1985');
  });

  it('jumps to a typed year and picks it by keyboard', () => {
    render(<Harness kind="date" initial="2026-12-22" onChange={vi.fn()} />);
    const dialog = openPicker();
    const year = within(dialog).getByRole('combobox', { name: 'Year' });
    for (const key of '1985') fireEvent.keyDown(year, { key });
    expect(year).toHaveAttribute('aria-expanded', 'true');
    fireEvent.keyDown(year, { key: 'PageDown' }); // a decade on
    fireEvent.keyDown(year, { key: 'Enter' });
    expect(year).toHaveTextContent('1995');
    expect(year).toHaveAttribute('aria-expanded', 'false');
  });

  it('Escape closes the year list and leaves the picker open', () => {
    render(<Harness kind="date" initial="2026-12-22" onChange={vi.fn()} />);
    const dialog = openPicker();
    const year = within(dialog).getByRole('combobox', { name: 'Year' });
    fireEvent.keyDown(year, { key: 'ArrowDown' });
    expect(within(dialog).getByRole('listbox')).toBeInTheDocument();
    fireEvent.keyDown(year, { key: 'Escape' });
    expect(within(dialog).queryByRole('listbox')).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Choose start date' })).toBeInTheDocument();
  });

  it('does not offer days before min', () => {
    // An empty field opens on today's month (or min's, if later), so today is pinned
    // to December 2026: from January on, 9 December wasn't on the grid.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-15T12:00:00Z'));
    try {
      const onChange = vi.fn();
      render(<DateInput aria-label="Start" value="" min="2026-12-10" onChange={onChange} />);
      const dialog = openPicker();
      const early = within(dialog).getByRole('button', { name: 'Wednesday, December 9, 2026' });
      expect(early).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(early);
      expect(onChange).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('is the native input on phones', () => {
    mobile = true;
    const { container } = render(
      <DateInput aria-label="Start" value="2026-12-22" onChange={vi.fn()} />,
    );
    const input = container.querySelector('input')!;
    expect(input).toHaveAttribute('type', 'date');
    expect(input).toHaveValue('2026-12-22');
  });
});

describe('DateTimeInput', () => {
  it('shows the time on the chosen clock', () => {
    render(<Harness kind="datetime" initial="2026-12-22T15:30" onChange={vi.fn()} />);
    expect(screen.getByRole('combobox', { name: 'Start time' })).toHaveValue('3:30 PM');
    cleanup();

    fmt = { locale: 'en-US', firstDay: 0, hour12: false, timeZone: 'America/New_York' };
    render(<Harness kind="datetime" initial="2026-12-22T15:30" onChange={vi.fn()} />);
    expect(screen.getByRole('combobox', { name: 'Start time' })).toHaveValue('15:30');
  });

  it('commits a typed time and keeps the date', () => {
    const onChange = vi.fn();
    render(<Harness kind="datetime" initial="2026-12-22T15:30" onChange={onChange} />);
    const time = screen.getByRole('combobox', { name: 'Start time' });
    fireEvent.change(time, { target: { value: '9am' } });
    fireEvent.keyDown(time, { key: 'Enter' });
    expect(onChange).toHaveBeenLastCalledWith('2026-12-22T09:00');
    expect(time).toHaveValue('9:00 AM');
  });

  it('keeps the time when the date changes', () => {
    const onChange = vi.fn();
    render(<Harness kind="datetime" initial="2026-12-22T15:30" onChange={onChange} />);
    const date = screen.getByRole('textbox', { name: 'Start' });
    fireEvent.change(date, { target: { value: '1/5/2027' } });
    fireEvent.blur(date);
    expect(onChange).toHaveBeenLastCalledWith('2027-01-05T15:30');
  });

  it('picks a time from the list by keyboard', () => {
    const onChange = vi.fn();
    render(<Harness kind="datetime" initial="2026-12-22T15:30" onChange={onChange} />);
    const time = screen.getByRole('combobox', { name: 'Start time' });
    fireEvent.keyDown(time, { key: 'ArrowDown' }); // opens on the current step
    expect(time).toHaveAttribute('aria-expanded', 'true');
    const list = screen.getByRole('listbox', { name: 'Start time' });
    expect(within(list).getAllByRole('option')).toHaveLength(48);
    fireEvent.keyDown(time, { key: 'ArrowDown' }); // 16:00
    fireEvent.keyDown(time, { key: 'Enter' });
    expect(onChange).toHaveBeenLastCalledWith('2026-12-22T16:00');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('gives a date picked into an empty field a default time', () => {
    const onChange = vi.fn();
    render(<Harness kind="datetime" initial="" onChange={onChange} />);
    const date = screen.getByRole('textbox', { name: 'Start' });
    fireEvent.change(date, { target: { value: '1/5/2027' } });
    fireEvent.blur(date);
    expect(onChange).toHaveBeenLastCalledWith('2027-01-05T09:00');
  });

  it('is the native input on phones', () => {
    mobile = true;
    const { container } = render(
      <DateTimeInput aria-label="Start" value="2026-12-22T15:30" onChange={vi.fn()} />,
    );
    expect(container.querySelector('input')).toHaveAttribute('type', 'datetime-local');
  });
});
