import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Button } from 'antd';
import { CarryOutOutlined, ReloadOutlined } from '@ant-design/icons';
import PageHeader from '../../components/shared/PageHeader';
import apiService from '../../services/api';
import { LoadingState } from '../../components/shared/LoadingState';
import { usePermission } from '../../hooks/usePermission';
import {
  CHECKLIST_PERMISSIONS, checklistApi, type ChecklistLog, type ChecklistMachine, type Frequency,
} from '../../components/maintenanceChecklist/api';
import { ChecklistStyles, PillSwitch } from '../../components/maintenanceChecklist/shared';
import { InspectionEntry, type EntryPreset } from '../../components/maintenanceChecklist/InspectionEntry';
import { ChecklistSetup, type SetupPreset } from '../../components/maintenanceChecklist/ChecklistSetup';
import { InspectionHistory } from '../../components/maintenanceChecklist/InspectionHistory';

type Tab = 'entry' | 'setup' | 'history';
const TABS: Array<{ value: Tab; label: string }> = [
  { value: 'entry', label: 'Daily / Weekly Inspection Entry' },
  { value: 'setup', label: 'Machine Checklist Setup (Templates)' },
  { value: 'history', label: 'Inspection History & Compliance' },
];
const SPOKE_DIVISION = 'DIV-001-SPI';

/** Machine Preventive Checklists: per-machine checkpoints, daily / weekly / monthly inspections and compliance. */
export default function MachineChecklists() {
  const { can, divisionsUnrestricted } = usePermission();
  const [tab, setTab] = useState<Tab>('entry');
  const [machines, setMachines] = useState<ChecklistMachine[]>();
  const [failed, setFailed] = useState(false);
  const [divisionId, setDivisionId] = useState<string>();
  const [departmentId, setDepartmentId] = useState<string>();
  const [departmentNames, setDepartmentNames] = useState<Record<string, string>>({});
  const [refreshKey, setRefreshKey] = useState(0);
  const [preset, setPreset] = useState<EntryPreset>();
  const [setupPreset, setSetupPreset] = useState<SetupPreset>();

  const loadMachines = useCallback(async () => {
    try {
      setMachines(await checklistApi.machines());
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => { void loadMachines(); }, [loadMachines]);

  // Department names for the Department filter (machines carry only the department id).
  useEffect(() => {
    let current = true;
    apiService.get<any>('/departments', { limit: 500 })
      .then((res: any) => {
        const list: any[] = Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : [];
        if (current) setDepartmentNames(Object.fromEntries(list.map((d) => [d.id, d.name || d.departmentName || d.code || ''])));
      })
      .catch(() => { /* the filter still lists departments, unnamed */ });
    return () => { current = false; };
  }, []);

  // Divisions come from the machines the server returned, so they are already limited to the user's access.
  const divisionOptions = useMemo(() => {
    const seen = new Map<string, { label: string; code: string }>();
    for (const m of machines ?? []) {
      if (m.divisionId && !seen.has(m.divisionId)) seen.set(m.divisionId, { label: m.divisionName || m.divisionCode || 'Division', code: m.divisionCode || '' });
    }
    return [...seen.entries()].sort((a, b) => a[1].code.localeCompare(b[1].code)).map(([value, d]) => ({ value, label: d.label, code: d.code }));
  }, [machines]);
  const locked = !divisionsUnrestricted && divisionOptions.length === 1;
  useEffect(() => {
    if (divisionId || !divisionOptions.length) return;
    setDivisionId((divisionOptions.find(d => d.code === SPOKE_DIVISION) ?? divisionOptions[0]).value);
  }, [divisionOptions, divisionId]);

  const canManage = can(CHECKLIST_PERMISSIONS.manage);
  const canRecord = CHECKLIST_PERMISSIONS.record.some(p => can(p));
  const canCreateJobCard = can('maintenance.job_card.create');
  const options = divisionOptions.map(({ value, label }) => ({ value, label }));
  const changeDivision = (id?: string) => {
    const next = locked ? divisionId : id;
    if (next !== divisionId) setDepartmentId(undefined);
    setDivisionId(next);
  };
  const departmentProps = { departmentId, onDepartmentChange: setDepartmentId, departmentNames };

  /** From an empty inspection sheet straight to that machine's checklist in Setup. */
  const configure = (machine: ChecklistMachine, frequency: Frequency) => {
    if (machine.divisionId && !locked) setDivisionId(machine.divisionId);
    setDepartmentId(machine.departmentId ?? undefined);
    setSetupPreset({ machineId: machine.id, frequency, nonce: Date.now() });
    setTab('setup');
  };

  const openInEntry = (log: ChecklistLog) => {
    setDepartmentId(machines?.find(m => m.id === log.machineId)?.departmentId ?? undefined);
    setPreset({ machineId: log.machineId, divisionId: log.divisionId, frequency: log.frequency, inspectionDate: log.inspectionDate, shift: log.shift, nonce: Date.now() });
    setTab('entry');
  };

  return (
    <main className="mc-page">
      <ChecklistStyles />
      <PageHeader title="Machine Checklists" subtitle="Machine Preventive Checklists · daily, weekly and monthly inspections" icon={<CarryOutOutlined />} />
      <div className="mc-between">
        <PillSwitch large label="Machine checklist views" value={tab} onChange={setTab} options={TABS} />
        <Button icon={<ReloadOutlined />} onClick={() => { void loadMachines(); setRefreshKey(k => k + 1); }}>Refresh</Button>
      </div>
      {failed ? <Alert type="error" showIcon message="Unable to load machines." action={<Button onClick={() => void loadMachines()}>Retry</Button>} />
        : !machines ? <LoadingState size="large" title="Loading Machine Checklists" subtitle="Fetching machines and checkpoints…" />
        : !machines.length ? <Alert type="warning" showIcon message="No active machines are available in your divisions." />
        : <>
          {/* Tabs stay mounted so a half-ticked inspection survives a visit to another tab. */}
          <div hidden={tab !== 'entry'}>
            <InspectionEntry machines={machines} divisionId={divisionId} onDivisionChange={changeDivision} divisionOptions={options} locked={locked}
              {...departmentProps} canRecord={canRecord} canCreateJobCard={canCreateJobCard} preset={preset}
              onSaved={() => { setRefreshKey(k => k + 1); }} onConfigure={configure} />
          </div>
          <div hidden={tab !== 'setup'}>
            <ChecklistSetup machines={machines} divisionId={divisionId} onDivisionChange={changeDivision} divisionOptions={options} locked={locked}
              {...departmentProps} canManage={canManage} onChanged={() => void loadMachines()} preset={setupPreset} />
          </div>
          {tab === 'history' && (
            <InspectionHistory machines={machines} divisionId={divisionId} onDivisionChange={changeDivision} divisionOptions={options} locked={locked}
              refreshKey={refreshKey} onOpenInEntry={openInEntry} />
          )}
        </>}
    </main>
  );
}
