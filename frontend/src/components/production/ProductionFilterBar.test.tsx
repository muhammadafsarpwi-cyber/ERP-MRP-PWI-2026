import React from 'react';
import '@testing-library/jest-dom';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import ProductionFilterBar, {
  ProductionFilterValues,
  ProductionFilterOptions,
  buildProductionFilterChips,
  isProducibleItem,
  productionPresetToRange,
  removeProductionFilter,
} from './ProductionFilterBar';

beforeAll(() => {
  // antd's breakpoint hook needs matchMedia, which jsdom does not provide.
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
});

const DIV_A = 'div-a';
const DIV_B = 'div-b';

const options: ProductionFilterOptions = {
  divisions: [
    { id: DIV_A, name: 'Spoke Division', divisionCode: 'SPD' },
    { id: DIV_B, name: 'Nipple Division', divisionCode: 'NPD' },
  ],
  sections: [
    { id: 'sec-a', name: 'Spoke Section', divisionId: DIV_A },
    { id: 'sec-b', name: 'Nipple Section', divisionId: DIV_B },
  ],
  departments: [
    { id: 'dept-a', name: 'Swaging Dept', divisionId: DIV_A, sectionId: 'sec-a' },
    { id: 'dept-b', name: 'Threading Dept', divisionId: DIV_B, sectionId: 'sec-b' },
  ],
  warehouses: [{ id: 'wh-1', name: 'Main Warehouse', warehouseCode: 'MW' }],
  shifts: [{ id: 'sh-1', name: 'Morning', startTime: '07:00', endTime: '15:00' }],
  machines: [
    { id: 'm1', machineCode: 'FT-04', name: 'Forming 4', departmentId: 'dept-a' },
    { id: 'm2', machineCode: 'TH-01', name: 'Thread 1', departmentId: 'dept-b' },
  ],
  items: [
    { id: 'it-a', name: 'Spoke 2.0mm', itemCode: 'WIP-SPK-001', itemType: 'WORK_IN_PROGRESS', divisionId: DIV_A },
    { id: 'it-b', name: 'Nipple 14G', itemCode: 'FG-NPL-001', itemType: 'FINISHED_GOOD', divisionId: DIV_B },
    { id: 'it-rm', name: 'Wire Rod', itemCode: 'RM-WIRE-001', itemType: 'RAW_MATERIAL', divisionId: DIV_A },
  ],
  statuses: [
    { id: 'COMPLETED', name: 'Completed' },
    { id: 'DRAFT', name: 'Draft' },
  ],
};

const base: ProductionFilterValues = { datePreset: 'last7Days' };

function setup(value: ProductionFilterValues = base) {
  const onApply = jest.fn();
  const onReset = jest.fn();
  const utils = render(<ProductionFilterBar value={value} onApply={onApply} onReset={onReset} options={options} />);
  return { onApply, onReset, ...utils };
}

describe('ProductionFilterBar helpers', () => {
  it('Last 7 Days covers today and the 6 days before; All Dates sends no dates', () => {
    const r = productionPresetToRange('last7Days');
    const days = (new Date(r.dateTo!).getTime() - new Date(r.dateFrom!).getTime()) / 86_400_000;
    expect(days).toBe(6);
    expect(productionPresetToRange('allDates')).toEqual({});
    expect(productionPresetToRange('custom', ['2026-11-01', '2026-11-15'])).toEqual({ dateFrom: '2026-11-01', dateTo: '2026-11-15' });
  });

  it('raw materials are not offered as produced items', () => {
    expect(isProducibleItem({ id: '1', name: 'x', itemType: 'RAW_MATERIAL' })).toBe(false);
    expect(isProducibleItem({ id: '2', name: 'x', itemCode: 'RM-WIRE-9' })).toBe(false);
    expect(isProducibleItem({ id: '3', name: 'x', itemType: 'WORK_IN_PROGRESS' })).toBe(true);
  });

  it('builds one chip per applied filter (not for the date)', () => {
    const chips = buildProductionFilterChips(
      { datePreset: 'thisMonth', divisionId: DIV_A, warehouseId: 'wh-1', machineNo: 'FT-04', status: 'DRAFT', itemId: 'it-a' },
      options,
    );
    expect(chips.map((c) => `${c.label}: ${c.value}`)).toEqual([
      'Division: SPD Spoke Division',
      'Warehouse: Main Warehouse',
      'Machine: FT-04',
      'Status: Draft',
      'Item: WIP-SPK-001 Spoke 2.0mm',
    ]);
  });

  it('removing a division also clears its section and department', () => {
    expect(removeProductionFilter({ ...base, divisionId: DIV_A, sectionId: 'sec-a', departmentId: 'dept-a', itemId: 'it-a' }, 'divisionId'))
      .toEqual({ ...base, divisionId: undefined, sectionId: undefined, departmentId: undefined, itemId: 'it-a' });
  });
});

describe('ProductionFilterBar', () => {
  it('shows the Main Dashboard style header: Filters button, active count, chips and Clear all', () => {
    setup({ ...base, divisionId: DIV_A, itemId: 'it-a' });
    expect(screen.getByTestId('production-filter-bar')).toHaveClass('erp-filter-bar');
    expect(screen.getByRole('button', { name: /Filters/ })).toBeInTheDocument();
    expect(screen.getByTestId('filter-chip-divisionId')).toHaveTextContent('Division: SPD Spoke Division');
    expect(screen.getByTestId('filter-chip-itemId')).toHaveTextContent('Item: WIP-SPK-001 Spoke 2.0mm');
    expect(screen.getByText('Clear all')).toBeInTheDocument();
    expect(screen.getByText('Last 7 Days')).toBeInTheDocument();
  });

  it('removing a chip applies immediately', () => {
    const { onApply } = setup({ ...base, divisionId: DIV_A, itemId: 'it-a' });
    const chip = screen.getByTestId('filter-chip-itemId');
    fireEvent.click(chip.querySelector('.anticon-close')!);
    expect(onApply).toHaveBeenCalledWith({ ...base, divisionId: DIV_A, itemId: undefined });
  });

  it('Clear all calls onReset', () => {
    const { onReset } = setup({ ...base, status: 'DRAFT' });
    fireEvent.click(screen.getByText('Clear all'));
    expect(onReset).toHaveBeenCalled();
  });

  it('opens all eight filter cards including Item', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: /Filters/ }));
    for (const label of ['Division', 'Section', 'Department', 'Warehouse', 'Shift', 'Machine No', 'Status', 'Item']) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    expect(screen.getByRole('button', { name: /Apply Filters/ })).toBeInTheDocument();
  });

  it('picking an item is a draft until Apply, then applies with the item id', async () => {
    const { onApply } = setup();
    fireEvent.click(screen.getByRole('button', { name: /Filters/ }));
    fireEvent.click(screen.getByText('All Items'));
    fireEvent.click(await screen.findByText('Spoke 2.0mm'));
    expect(onApply).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'search Apply Filters *' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Apply Filters/ }));
    expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ datePreset: 'last7Days', itemId: 'it-a' }));
  });

  it('Item options follow the chosen division and never include raw materials', async () => {
    setup({ ...base, divisionId: DIV_B });
    fireEvent.click(screen.getByRole('button', { name: /Filters/ }));
    fireEvent.click(screen.getByText('All Items'));
    expect(await screen.findByText('Nipple 14G')).toBeInTheDocument();
    expect(screen.queryByText('Spoke 2.0mm')).not.toBeInTheDocument();
    expect(screen.queryByText('Wire Rod')).not.toBeInTheDocument();
  });

  it('changing the date preset applies immediately with the other applied filters kept', async () => {
    const { onApply } = setup({ ...base, status: 'DRAFT' });
    fireEvent.click(screen.getByText('Last 7 Days'));
    fireEvent.click(await screen.findByText('This Month'));
    expect(onApply).toHaveBeenCalledWith({ ...base, status: 'DRAFT', datePreset: 'thisMonth', customRange: undefined });
  });

  describe('Standard Division rule (divisionRequired)', () => {
    const renderRequired = (extra: Record<string, unknown> = {}) => {
      const onApply = jest.fn();
      const onReset = jest.fn();
      render(
        <ProductionFilterBar
          value={{ ...base, divisionId: DIV_A }}
          onApply={onApply}
          onReset={onReset}
          options={options}
          divisionRequired
          defaultDivisionId={DIV_A}
          {...extra}
        />,
      );
      return { onApply, onReset };
    };

    it('offers no "All Divisions" option and lets the user switch to another allowed division', async () => {
      const { onApply } = renderRequired();
      fireEvent.click(screen.getByTestId('toggle-filters-btn'));
      fireEvent.click(screen.getAllByText(/Spoke Division/).at(-1)!);
      await screen.findByText('Nipple Division');
      expect(screen.queryByText('All Divisions')).not.toBeInTheDocument();
      fireEvent.click(screen.getByText('Nipple Division'));
      fireEvent.click(screen.getByRole('button', { name: /Apply Filters/ }));
      expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ divisionId: DIV_B }));
    });

    it('the division chip cannot be removed', () => {
      renderRequired();
      expect(screen.getByTestId('filter-chip-divisionId').querySelector('.anticon-close')).toBeNull();
    });

    it('Clear Filters is disabled while only the default division is set', () => {
      renderRequired();
      fireEvent.click(screen.getByTestId('toggle-filters-btn'));
      expect(screen.getByRole('button', { name: /Clear Filters/ })).toBeDisabled();
    });

    it('a single allowed division is locked', () => {
      renderRequired({ divisionLocked: true, options: { ...options, divisions: [options.divisions![0]] } });
      fireEvent.click(screen.getByTestId('toggle-filters-btn'));
      fireEvent.click(screen.getAllByText(/Spoke Division/).at(-1)!);
      expect(screen.queryByText('Nipple Division')).not.toBeInTheDocument();
    });
  });

  it('choosing Custom only reveals the range picker (no query until a range is picked)', async () => {
    const { onApply } = setup();
    fireEvent.click(screen.getByText('Last 7 Days'));
    fireEvent.click(await screen.findByText('Custom'));
    expect(onApply).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getAllByLabelText('Select custom date range').length).toBeGreaterThan(0));
  });
});
