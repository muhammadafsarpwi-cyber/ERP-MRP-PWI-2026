import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import DowntimeReasonSelect from './DowntimeReasonSelect';

describe('DowntimeReasonSelect', () => {
  beforeAll(() => {
    window.matchMedia = (query: string) =>
      ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList;
  });

  it('offers exactly the nine fixed reasons without a creation action', async () => {
    const onChange = jest.fn();
    render(<DowntimeReasonSelect onChange={onChange} />);
    fireEvent.mouseDown(screen.getByRole('combobox'));
    const options = await screen.findAllByRole('option');
    expect(options.map(option => option.textContent)).toEqual([
      'Material Shortage', 'Bobbin Not Available', 'Setup / Die & Machine Setting',
      'Manpower / Operator Shortage', 'No Order / Waiting', 'Power Outage / Load Shedding',
      'Electrical Maintenance', 'Mechanical Maintenance', 'Other',
    ]);
    expect(screen.queryByText(/Add Custom Reason/i)).not.toBeInTheDocument();
    fireEvent.click(options[8]);
    expect(onChange.mock.calls[0][0]).toBe('Other');
  });
});
