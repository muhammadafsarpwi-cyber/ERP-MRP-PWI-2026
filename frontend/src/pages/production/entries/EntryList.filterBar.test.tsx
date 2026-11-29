import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { BrowserRouter } from 'react-router-dom';
import { App } from 'antd';
import EntryList from './EntryList';
import apiService from '../../../services/api';
import { resetAllowedDivisionsCache } from '../../../hooks/useAllowedDivisions';
import { tabSessionCache } from '../../../services/tabSessionCache';

/**
 * Daily Production Entry — Main-Dashboard-style filter bar + Item filter.
 * Verifies the filters actually reach /production/entries and /entries/report.
 */

beforeAll(() => {
  window.matchMedia = () =>
    ({
      matches: true,
      media: '',
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
});

jest.mock('../../../services/api', () => ({
  __esModule: true,
  default: { get: jest.fn(), delete: jest.fn() },
}));

const apiMock = apiService as unknown as { get: jest.Mock; delete: jest.Mock };

jest.mock('./lookups', () => ({
  useLookups: () => ({
    divisions: [{ id: 'div-1', name: 'Control Cable Division', divisionCode: 'DIV-CCD' }],
    sections: [{ id: 'sec-1', name: 'Spiral', sectionCode: 'SEC-015', divisionId: 'div-1' }],
    departments: [{ id: 'dept-1', name: 'Flattening', departmentCode: 'CCD-DEPT001', divisionId: 'div-1', sectionId: 'sec-1' }],
    shifts: [{ id: 'shift-1', name: 'General Shift', shiftCode: 'GENERAL' }],
    machines: [{ id: 'm-1', name: 'Flattening Machine', machineCode: 'FT-04', departmentId: 'dept-1' }],
    items: [
      { id: 'item-flat', name: 'Flat Wire', itemCode: 'FLAT-WIRE-001', itemType: 'WORK_IN_PROGRESS', divisionId: 'div-1' },
      { id: 'item-rm', name: 'Wire Rod', itemCode: 'RM-WIRE-001', itemType: 'RAW_MATERIAL', divisionId: 'div-1' },
    ],
    uoms: [],
    uomConversions: [],
    hrEmployees: [],
    employeeFullName: (emp: any) => emp.name || emp.employeeCode,
    sectionsForDivision: () => [],
    departmentsForSection: () => [],
    employeesForDepartment: () => [],
  }),
}));

const callsTo = (url: string) => apiMock.get.mock.calls.filter((c) => c[0] === url).map((c) => c[1] as Record<string, unknown>);
const lastCallTo = (url: string) => callsTo(url).at(-1)!;

const renderList = () =>
  render(
    <App>
      <BrowserRouter>
        <EntryList />
      </BrowserRouter>
    </App>,
  );

/** Divisions the signed-in user may access (GET /dashboard/divisions). */
let allowed: Array<{ id: string; name: string; divisionCode: string }> = [];
const SPD = { id: 'div-spd', name: 'Spoke Division', divisionCode: 'DIV-SPD' };
const CCD = { id: 'div-1', name: 'Control Cable Division', divisionCode: 'DIV-CCD' };
const NB = { id: 'div-nb', name: 'NB Division', divisionCode: 'DIV-NB' };

describe('Daily Production Entry — filter bar', () => {
  beforeEach(() => {
    resetAllowedDivisionsCache();
    tabSessionCache.clear();
    localStorage.clear();
    allowed = [CCD];
    apiMock.get.mockReset();
    apiMock.get.mockImplementation(async (url: string) => {
      if (url === '/dashboard/divisions') return { success: true, data: allowed };
      if (url === '/production/entries') return { success: true, total: 0, data: [] };
      if (url === '/production/entries/report') return { success: true, entryCount: 0, departments: [], grandTotalsByUom: [] };
      return { success: true, data: [] };
    });
    sessionStorage.clear();
  });

  it('renders the Main Dashboard style bar and keeps the default Last 7 Days load', async () => {
    renderList();
    expect(screen.getByTestId('production-filter-bar')).toBeInTheDocument();
    expect(screen.getByText('Last 7 Days')).toBeInTheDocument();
    await waitFor(() => expect(callsTo('/production/entries').length).toBeGreaterThan(0));
    const first = lastCallTo('/production/entries');
    expect(first.dateFrom).toEqual(expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/));
    expect(first.dateTo).toEqual(expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/));
    expect(first.itemId).toBeUndefined();
  });

  it('applies the Item filter to both the list and the report, and shows it as a chip', async () => {
    renderList();
    await waitFor(() => expect(callsTo('/production/entries').length).toBeGreaterThan(0));

    fireEvent.click(screen.getByTestId('toggle-filters-btn'));
    fireEvent.click(screen.getByText('All Items'));
    expect(screen.queryByText('Wire Rod')).not.toBeInTheDocument(); // raw materials are not produced items
    fireEvent.click(await screen.findByText('Flat Wire'));
    fireEvent.click(screen.getByRole('button', { name: /Apply Filters/ }));

    await waitFor(() => expect(lastCallTo('/production/entries').itemId).toBe('item-flat'));
    expect(lastCallTo('/production/entries').page).toBe(1);
    expect(lastCallTo('/production/entries/report').itemId).toBe('item-flat');
    expect(screen.getByTestId('filter-chip-itemId')).toHaveTextContent('Item: FLAT-WIRE-001 Flat Wire');

    // removing the chip re-queries without the item
    fireEvent.click(screen.getByTestId('filter-chip-itemId').querySelector('.anticon-close')!);
    await waitFor(() => expect(lastCallTo('/production/entries').itemId).toBeUndefined());
    expect(lastCallTo('/production/entries/report').itemId).toBeUndefined();
  });

  it('keeps the existing filters: division, machine no and status reach the API', async () => {
    renderList();
    await waitFor(() => expect(callsTo('/production/entries').length).toBeGreaterThan(0));

    fireEvent.click(screen.getByTestId('toggle-filters-btn'));
    fireEvent.click(screen.getByText('All Machines'));
    fireEvent.click(await screen.findByText('Flattening Machine'));
    fireEvent.click(screen.getByText('All Statuses'));
    fireEvent.click(await screen.findByText('Completed'));
    fireEvent.click(screen.getByRole('button', { name: /Apply Filters/ }));

    await waitFor(() => expect(lastCallTo('/production/entries').divisionId).toBe('div-1'));
    expect(lastCallTo('/production/entries')).toEqual(expect.objectContaining({ machineNo: 'FT-04', status: 'COMPLETED' }));
    expect(lastCallTo('/production/entries/report')).toEqual(expect.objectContaining({ divisionId: 'div-1', machineNo: 'FT-04' }));
  });

  it('All Dates removes the date limit; Clear all returns to the default view', async () => {
    renderList();
    await waitFor(() => expect(callsTo('/production/entries').length).toBeGreaterThan(0));

    fireEvent.click(screen.getByText('Last 7 Days'));
    fireEvent.click(await screen.findByText('All Dates'));
    await waitFor(() => expect(lastCallTo('/production/entries').dateFrom).toBeUndefined());
    expect(lastCallTo('/production/entries').dateTo).toBeUndefined();

    fireEvent.click(screen.getByTestId('toggle-filters-btn'));
    fireEvent.click(screen.getByRole('button', { name: /Clear Filters/ }));
    await waitFor(() => expect(lastCallTo('/production/entries').dateFrom).toBeDefined());
  });

  describe('Standard Division rule', () => {
    it('several allowed divisions → opens on Spoke Division, never All Divisions', async () => {
      allowed = [CCD, NB, SPD];
      renderList();
      await waitFor(() => expect(callsTo('/production/entries').length).toBeGreaterThan(0));
      for (const call of callsTo('/production/entries')) expect(call.divisionId).toBe('div-spd');
      expect(lastCallTo('/production/entries/report').divisionId).toBe('div-spd');
      expect(screen.getByTestId('filter-chip-divisionId')).toHaveTextContent('Division: DIV-SPD Spoke Division');
    });

    it('several allowed divisions → the user default division wins', async () => {
      allowed = [CCD, NB, SPD];
      localStorage.setItem('erp_user', JSON.stringify({ id: 'u1', defaultDivisionId: 'div-nb' }));
      renderList();
      await waitFor(() => expect(callsTo('/production/entries').length).toBeGreaterThan(0));
      expect(lastCallTo('/production/entries').divisionId).toBe('div-nb');
    });

    it('one allowed division → selected and locked', async () => {
      allowed = [NB];
      renderList();
      await waitFor(() => expect(lastCallTo('/production/entries')?.divisionId).toBe('div-nb'));
      fireEvent.click(screen.getByTestId('toggle-filters-btn'));
      fireEvent.click(screen.getAllByText(/NB Division/).at(-1)!);
      expect(screen.queryByText('All Divisions')).not.toBeInTheDocument();
      expect(screen.queryByText('Spoke Division')).not.toBeInTheDocument();
    });

    it('switching division keeps one division; Clear returns to the default division', async () => {
      allowed = [CCD, SPD];
      renderList();
      await waitFor(() => expect(lastCallTo('/production/entries')?.divisionId).toBe('div-spd'));
      fireEvent.click(screen.getByTestId('toggle-filters-btn'));
      fireEvent.click(screen.getAllByText(/Spoke Division/).at(-1)!);
      fireEvent.click(await screen.findByText('Control Cable Division'));
      fireEvent.click(screen.getByRole('button', { name: /Apply Filters/ }));
      await waitFor(() => expect(lastCallTo('/production/entries').divisionId).toBe('div-1'));

      fireEvent.click(screen.getByText('Clear all'));
      await waitFor(() => expect(lastCallTo('/production/entries').divisionId).toBe('div-spd'));
      expect(lastCallTo('/production/entries/report').divisionId).toBe('div-spd');
    });
  });
});
