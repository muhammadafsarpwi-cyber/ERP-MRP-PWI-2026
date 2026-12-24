import React, { useMemo, useRef } from 'react';
import { Select } from 'antd';
import { nameCode } from '../../../components/sales/SheetGuide';
import type { useLookups } from '../entries/lookups';
import type { ShiftCrew } from '../entries/overtimeHours';
import { crewGroups, crewSum } from './shiftCrew.util';

interface CrewSelectProps {
  lookups: ReturnType<typeof useLookups>;
  departmentId?: string;
  /** Members on record, kept in the list after they moved or left. */
  saved?: ShiftCrew['operators'];
  value: string[];
  disabled?: boolean;
  onChange: (ids: string[]) => void;
}

/** Everyone present on the shift. All names stay visible, so the crew can be checked against the floor. */
export const CrewSelect: React.FC<CrewSelectProps> = ({ lookups, departmentId, saved, value, disabled, onChange }) => {
  const { departments, hrEmployees, employeeFullName, loadEmployeesForDepartment } = lookups;
  const asked = useRef(new Set<string>());
  const groups = useMemo(() => crewGroups({ hrEmployees, departments, employeeFullName }, departmentId, saved).map((g) => ({
    label: g.label, options: g.options.map((o) => ({ value: o.value, label: nameCode(o.name, o.code) })),
  })), [hrEmployees, departments, employeeFullName, departmentId, saved]);

  /** Without access to HR only the picked department is loaded. Its neighbours are read when the list is first opened. */
  const loadDivision = () => {
    const divisionId = departments.find((d) => d.id === departmentId)?.divisionId;
    for (const { id } of departments.filter((d) => divisionId && d.divisionId === divisionId)) {
      if (asked.current.has(id) || hrEmployees.some((e) => e.departmentId === id)) continue;
      asked.current.add(id);
      void loadEmployeesForDepartment(id);
    }
  };

  return (
    <Select
      mode="multiple" aria-label="Present shift crew" placeholder="Select everyone present" allowClear showSearch optionFilterProp="label"
      popupMatchSelectWidth={false} notFoundContent="No active employee matches. Check the department in HR."
      value={value} disabled={disabled} options={groups} onChange={onChange} onOpenChange={(open) => { if (open) loadDivision(); }}
    />
  );
};

export const CrewTotal: React.FC<{ count: number; hours: number }> = ({ count, hours }) => {
  const { sum, total } = crewSum(count, hours);
  return (
    <div className="fx-readout fx-crew-total" role="status">
      {count ? <><span>{sum}</span><strong>{total}</strong></> : <span>Select the crew</span>}
    </div>
  );
};
