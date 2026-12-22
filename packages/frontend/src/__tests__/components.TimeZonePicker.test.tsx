import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import { useState } from 'react';

let mobile = false;
vi.mock('../hooks/useIsMobile.js', () => ({ useIsMobile: () => mobile }));

const { TimeZonePicker } = await import('../components/TimeZonePicker');

function Harness({
  onChange,
  onParentKey,
}: {
  onChange: (z: string) => void;
  onParentKey?: () => void;
}) {
  const [zone, setZone] = useState('America/New_York');
  return (
    <div onKeyDown={onParentKey}>
      <TimeZonePicker
        value={zone}
        ariaLabel="Time zone"
        onChange={(z) => {
          setZone(z);
          onChange(z);
        }}
      />
    </div>
  );
}

beforeEach(() => {
  mobile = false;
});
afterEach(cleanup);

describe('TimeZonePicker', () => {
  it('narrows the list as you type and picks with Enter', () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const input = screen.getByRole('combobox', { name: 'Time zone' });
    expect(input).toHaveValue('America/New York');

    fireEvent.change(input, { target: { value: 'tokyo' } });
    const list = screen.getByRole('listbox', { name: 'Time zone' });
    const options = within(list).getAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['Asia/TokyoUTC+09:00']);

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('Asia/Tokyo');
    expect(input).toHaveValue('Asia/Tokyo');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('lists names with a word starting with the query first', () => {
    render(<Harness onChange={vi.fn()} />);
    const input = screen.getByRole('combobox', { name: 'Time zone' });
    fireEvent.change(input, { target: { value: 'to' } });
    const names = within(screen.getByRole('listbox'))
      .getAllByRole('option')
      .map((o) => o.textContent ?? '');
    const tokyo = names.findIndex((n) => n.startsWith('Asia/Tokyo'));
    const freetown = names.findIndex((n) => n.startsWith('Africa/Freetown'));
    expect(tokyo).toBeGreaterThanOrEqual(0);
    expect(freetown).toBeGreaterThan(tokyo);
  });

  it('matches spaces against underscores', () => {
    render(<Harness onChange={vi.fn()} />);
    const input = screen.getByRole('combobox', { name: 'Time zone' });
    fireEvent.change(input, { target: { value: 'los ang' } });
    const names = within(screen.getByRole('listbox'))
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(names.some((n) => n?.startsWith('America/Los Angeles'))).toBe(true);
  });

  it('drops text that was not picked from the list', () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const input = screen.getByRole('combobox', { name: 'Time zone' });
    fireEvent.change(input, { target: { value: 'not a zone' } });
    fireEvent.blur(input);
    expect(onChange).not.toHaveBeenCalled();
    expect(input).toHaveValue('America/New York');
  });

  it('closes its list on Escape without closing the dialog around it', () => {
    const onParentKey = vi.fn();
    render(<Harness onChange={vi.fn()} onParentKey={onParentKey} />);
    const input = screen.getByRole('combobox', { name: 'Time zone' });
    fireEvent.click(input);
    expect(screen.getByRole('listbox')).toBeTruthy();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onParentKey).not.toHaveBeenCalled();
  });

  it('uses the native select on phones', () => {
    mobile = true;
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const select = screen.getByRole('combobox', { name: 'Time zone' });
    expect(select.tagName).toBe('SELECT');
    fireEvent.change(select, { target: { value: 'Europe/Berlin' } });
    expect(onChange).toHaveBeenCalledWith('Europe/Berlin');
  });
});
