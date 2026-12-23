import React, { useState } from 'react';
import { Button, ConfigProvider, Input, Select, Switch, Tooltip } from 'antd';
import {
  PlusOutlined,
  DeleteOutlined,
  ArrowUpOutlined,
  ArrowDownOutlined,
  ReloadOutlined,
  DownOutlined,
  RightOutlined,
} from '@ant-design/icons';
import SettingsField from './SettingsField';
import {
  DEPARTMENT_SCENE_CATALOG,
  DepartmentSceneKey,
  DepartmentStage,
  DivisionFlowLayout,
  DivisionLifecycleConfig,
  SCENE_PRESET_MAP,
  StrandingProcessConfig,
  WelcomePortalConfig,
  getDefaultDivisionLifecycles,
  getDefaultStrandingConfig,
  inferSceneKeyFromDepartmentName,
} from '../../config/companyWelcomeConfig';

interface Props {
  value: WelcomePortalConfig;
  onChange: (next: WelcomePortalConfig) => void;
  /** Read-only: divisions can still be opened, but nothing can be changed. */
  disabled?: boolean;
}

const FLOW_LAYOUT_OPTIONS: { value: DivisionFlowLayout; label: string }[] = [
  { value: 'sequential', label: 'Department stages' },
  { value: 'wire_and_stranding', label: 'Department stages, then stranding' },
  { value: 'stranding', label: 'Stranding only' },
];

const PULSE_SPEED_OPTIONS = [
  { value: 1800, label: 'Fast, 1.8 s per stage' },
  { value: 2600, label: 'Balanced, 2.6 s per stage' },
  { value: 3800, label: 'Slow, 3.8 s per stage' },
];

const SCENE_SELECT_OPTIONS = DEPARTMENT_SCENE_CATALOG.map((preset) => ({
  value: preset.key,
  label: preset.label,
}));

const StageRoute: React.FC<{ label: string; stages: string[] }> = ({ label, stages }) => (
  <ol className="welcome-route" aria-label={label}>
    {stages.map((stage, idx) => <li key={idx}>{stage}</li>)}
  </ol>
);

export const WelcomeDivisionSettings: React.FC<Props> = ({ value, onChange, disabled = false }) => {
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>(() => {
    const first = value.divisions[0]?.id;
    return first ? { [first]: true } : {};
  });
  const [newDeptInputs, setNewDeptInputs] = useState<Record<string, string>>({});
  const [newStrandInputs, setNewStrandInputs] = useState<Record<string, string>>({});

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const updateDivisions = (nextDivisions: DivisionLifecycleConfig[]) => {
    onChange({
      ...value,
      divisions: nextDivisions,
    });
  };

  const handleAddDivision = () => {
    const nextNum = value.divisions.length + 1;
    const newId = `div-custom-${Date.now()}-${nextNum}`;
    const newDiv: DivisionLifecycleConfig = {
      id: newId,
      code: `DIV-0${nextNum}`,
      name: `Division ${nextNum}`,
      subtitle: 'Automated manufacturing, processing, packing, and dispatch lifecycle.',
      flowLayout: 'sequential',
      enabled: true,
      departments: [
        {
          id: `${newId}-1`,
          name: 'Raw Material',
          sceneKey: 'raw_material',
          backgroundUrl: SCENE_PRESET_MAP.raw_material.imageUrl,
        },
        {
          id: `${newId}-2`,
          name: 'Processing Department',
          sceneKey: 'wire_drawing',
          backgroundUrl: SCENE_PRESET_MAP.wire_drawing.imageUrl,
        },
        {
          id: `${newId}-3`,
          name: 'Packing Department',
          sceneKey: 'packing_dispatch',
          backgroundUrl: SCENE_PRESET_MAP.packing_dispatch.imageUrl,
        },
        {
          id: `${newId}-4`,
          name: 'Dispatch Department',
          sceneKey: 'global_earth',
          backgroundUrl: SCENE_PRESET_MAP.global_earth.imageUrl,
        },
      ],
    };
    setExpandedIds((prev) => ({ ...prev, [newId]: true }));
    updateDivisions([...value.divisions, newDiv]);
  };

  const handleRemoveDivision = (divisionId: string) => {
    updateDivisions(value.divisions.filter((d) => d.id !== divisionId));
  };

  const handleMoveDivision = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= value.divisions.length) return;
    const copy = [...value.divisions];
    const [moved] = copy.splice(index, 1);
    copy.splice(target, 0, moved);
    updateDivisions(copy);
  };

  const handlePatchDivision = (
    divisionId: string,
    patch: Partial<DivisionLifecycleConfig>,
  ) => {
    updateDivisions(
      value.divisions.map((div) => {
        if (div.id !== divisionId) return div;
        const next: DivisionLifecycleConfig = { ...div, ...patch };
        if (
          (next.flowLayout === 'stranding' ||
            next.flowLayout === 'wire_and_stranding') &&
          !next.stranding
        ) {
          next.stranding = getDefaultStrandingConfig();
        }
        return next;
      }),
    );
  };

  const handleAddDepartment = (divisionId: string) => {
    const rawName = (newDeptInputs[divisionId] || '').trim();
    if (!rawName) return;
    const autoScene = inferSceneKeyFromDepartmentName(rawName);
    updateDivisions(
      value.divisions.map((div) => {
        if (div.id !== divisionId) return div;
        const nextStage: DepartmentStage = {
          id: `${divisionId}-dept-${Date.now()}-${div.departments.length + 1}`,
          name: rawName,
          sceneKey: autoScene,
          backgroundUrl: SCENE_PRESET_MAP[autoScene].imageUrl,
        };
        return {
          ...div,
          departments: [...div.departments, nextStage],
        };
      }),
    );
    setNewDeptInputs((prev) => ({ ...prev, [divisionId]: '' }));
  };

  const handleRenameDepartment = (
    divisionId: string,
    deptId: string,
    name: string,
  ) => {
    updateDivisions(
      value.divisions.map((div) => {
        if (div.id !== divisionId) return div;
        return {
          ...div,
          departments: div.departments.map((d) =>
            d.id === deptId ? { ...d, name } : d,
          ),
        };
      }),
    );
  };

  const handleChangeDepartmentScene = (
    divisionId: string,
    deptId: string,
    sceneKey: DepartmentSceneKey,
  ) => {
    updateDivisions(
      value.divisions.map((div) => {
        if (div.id !== divisionId) return div;
        return {
          ...div,
          departments: div.departments.map((d) =>
            d.id === deptId
              ? {
                  ...d,
                  sceneKey,
                  backgroundUrl: SCENE_PRESET_MAP[sceneKey].imageUrl,
                }
              : d,
          ),
        };
      }),
    );
  };

  const handleRemoveDepartment = (divisionId: string, deptId: string) => {
    updateDivisions(
      value.divisions.map((div) => {
        if (div.id !== divisionId) return div;
        return {
          ...div,
          departments: div.departments.filter((d) => d.id !== deptId),
        };
      }),
    );
  };

  const handleMoveDepartment = (
    divisionId: string,
    deptIndex: number,
    direction: -1 | 1,
  ) => {
    updateDivisions(
      value.divisions.map((div) => {
        if (div.id !== divisionId) return div;
        const target = deptIndex + direction;
        if (target < 0 || target >= div.departments.length) return div;
        const copy = [...div.departments];
        const [moved] = copy.splice(deptIndex, 1);
        copy.splice(target, 0, moved);
        return { ...div, departments: copy };
      }),
    );
  };

  const handleAddStrand = (divisionId: string) => {
    const strandName = (newStrandInputs[divisionId] || '').trim();
    if (!strandName) return;
    updateDivisions(
      value.divisions.map((div) => {
        if (div.id !== divisionId) return div;
        const base = div.stranding || getDefaultStrandingConfig();
        return {
          ...div,
          stranding: {
            ...base,
            inputStrands: [...base.inputStrands, strandName],
          },
        };
      }),
    );
    setNewStrandInputs((prev) => ({ ...prev, [divisionId]: '' }));
  };

  const handleUpdateStrand = (
    divisionId: string,
    strandIdx: number,
    text: string,
  ) => {
    updateDivisions(
      value.divisions.map((div) => {
        if (div.id !== divisionId) return div;
        const base = div.stranding || getDefaultStrandingConfig();
        const nextStrands = base.inputStrands.map((s, idx) =>
          idx === strandIdx ? text : s,
        );
        return {
          ...div,
          stranding: { ...base, inputStrands: nextStrands },
        };
      }),
    );
  };

  const handleRemoveStrand = (divisionId: string, strandIdx: number) => {
    updateDivisions(
      value.divisions.map((div) => {
        if (div.id !== divisionId) return div;
        const base = div.stranding || getDefaultStrandingConfig();
        if (base.inputStrands.length <= 1) return div;
        return {
          ...div,
          stranding: {
            ...base,
            inputStrands: base.inputStrands.filter((_, idx) => idx !== strandIdx),
          },
        };
      }),
    );
  };

  const activeCount = value.divisions.filter((d) => d.enabled).length;

  return (
    <ConfigProvider componentDisabled={disabled}>
      <section className="welcome-divisions" data-testid="welcome-divisions-settings">
        <div className="welcome-divisions-head">
          <div>
            <h3 className="company-settings-section-title">Welcome page divisions</h3>
            <p className="company-settings-section-desc">
              Divisions, stages and background scenes shown before sign-in. Saved in this browser only.
            </p>
            <span className="welcome-divisions-count">
              {activeCount} of {value.divisions.length} Active on Welcome Page
            </span>
          </div>
          <div className="welcome-divisions-actions">
            <Button
              icon={<ReloadOutlined />}
              onClick={() => onChange({ ...value, divisions: getDefaultDivisionLifecycles() })}
              data-testid="reset-welcome-divisions-btn"
            >
              Reset to defaults
            </Button>
            <Button icon={<PlusOutlined />} onClick={handleAddDivision} data-testid="add-welcome-division-btn">
              Add division
            </Button>
          </div>
        </div>

        <div className="welcome-fields">
          <SettingsField label="Page subtitle">
            {(id) => (
              <Input
                id={id}
                value={value.portalTagline}
                onChange={(e) => onChange({ ...value, portalTagline: e.target.value })}
              />
            )}
          </SettingsField>
          <SettingsField label="Stage speed">
            {(id) => (
              <Select
                id={id}
                value={value.stagePulseIntervalMs}
                onChange={(ms) => onChange({ ...value, stagePulseIntervalMs: ms })}
                options={PULSE_SPEED_OPTIONS}
              />
            )}
          </SettingsField>
          <SettingsField label="Advance stages automatically">
            {(id) => (
              <div className="welcome-switch-line">
                <Switch
                  id={id}
                  checked={value.autoCycleDivisions}
                  onChange={(checked) => onChange({ ...value, autoCycleDivisions: checked })}
                />
              </div>
            )}
          </SettingsField>
        </div>

        {value.divisions.map((div, idx) => {
          const isExpanded = Boolean(expandedIds[div.id]);
          const hasStages = div.flowLayout !== 'stranding';
          const stranding = div.flowLayout === 'sequential' ? undefined : div.stranding;
          const patchStranding = (patch: Partial<StrandingProcessConfig>) =>
            handlePatchDivision(div.id, {
              stranding: { ...(div.stranding || getDefaultStrandingConfig()), ...patch },
            });

          return (
            <div key={div.id} className="welcome-division" data-testid={`division-config-card-${div.id}`}>
              <div className="welcome-division-head">
                <button
                  type="button"
                  className="welcome-division-toggle"
                  aria-expanded={isExpanded}
                  onClick={() => toggleExpand(div.id)}
                >
                  {isExpanded ? <DownOutlined /> : <RightOutlined />}
                  <span className="welcome-division-name">{div.name}</span>
                  <span>{div.code}</span>
                </button>
                <div className="welcome-division-actions">
                  <Tooltip title="Show on Welcome page">
                    <Switch
                      size="small"
                      checked={div.enabled}
                      onChange={(checked) => handlePatchDivision(div.id, { enabled: checked })}
                      aria-label={`Show ${div.name} on the Welcome page`}
                    />
                  </Tooltip>
                  <Button
                    type="text"
                    size="small"
                    icon={<ArrowUpOutlined />}
                    disabled={disabled || idx === 0}
                    onClick={() => handleMoveDivision(idx, -1)}
                    aria-label={`Move ${div.name} up`}
                  />
                  <Button
                    type="text"
                    size="small"
                    icon={<ArrowDownOutlined />}
                    disabled={disabled || idx === value.divisions.length - 1}
                    onClick={() => handleMoveDivision(idx, 1)}
                    aria-label={`Move ${div.name} down`}
                  />
                  <Button
                    type="text"
                    size="small"
                    icon={<DeleteOutlined />}
                    onClick={() => handleRemoveDivision(div.id)}
                    aria-label={`Remove ${div.name}`}
                  />
                </div>
              </div>

              {hasStages && (
                <StageRoute label={`${div.name} stages`} stages={div.departments.map((d) => d.name)} />
              )}
              {stranding && (
                <StageRoute
                  label={`${div.name} stranding`}
                  stages={[
                    stranding.inputStrands.join(' + '),
                    stranding.strandingDepartment,
                    stranding.bundleOutput,
                    stranding.finalStage,
                  ]}
                />
              )}

              {isExpanded && (
                <div className="welcome-division-body">
                  <div className="welcome-fields">
                    <SettingsField label="Division name">
                      {(id) => (
                        <Input
                          id={id}
                          value={div.name}
                          onChange={(e) => handlePatchDivision(div.id, { name: e.target.value })}
                          placeholder="e.g. Spoke Division"
                        />
                      )}
                    </SettingsField>
                    <SettingsField label="Division code">
                      {(id) => (
                        <Input
                          id={id}
                          value={div.code}
                          onChange={(e) => handlePatchDivision(div.id, { code: e.target.value })}
                          placeholder="e.g. DIV-001-SPI"
                        />
                      )}
                    </SettingsField>
                    <SettingsField label="Flow">
                      {(id) => (
                        <Select
                          id={id}
                          value={div.flowLayout}
                          onChange={(layout) => handlePatchDivision(div.id, { flowLayout: layout })}
                          options={FLOW_LAYOUT_OPTIONS}
                        />
                      )}
                    </SettingsField>
                  </div>

                  <SettingsField label="Description">
                    {(id) => (
                      <Input
                        id={id}
                        value={div.subtitle}
                        onChange={(e) => handlePatchDivision(div.id, { subtitle: e.target.value })}
                        placeholder="One line shown under the division name"
                      />
                    )}
                  </SettingsField>

                  {hasStages && (
                    <div className="welcome-stage-group">
                      <span className="company-settings-field-label">Stages and background scenes</span>
                      {div.departments.map((dept, dIdx) => (
                        <div key={dept.id} className="welcome-stage-row">
                          <span className="welcome-stage-num">{dIdx + 1}</span>
                          <Input
                            value={dept.name}
                            onChange={(e) => handleRenameDepartment(div.id, dept.id, e.target.value)}
                            aria-label={`${div.name} stage ${dIdx + 1}`}
                          />
                          <Select
                            value={dept.sceneKey || inferSceneKeyFromDepartmentName(dept.name)}
                            onChange={(sceneKey) => handleChangeDepartmentScene(div.id, dept.id, sceneKey)}
                            options={SCENE_SELECT_OPTIONS}
                            aria-label={`${dept.name} background scene`}
                          />
                          <div className="welcome-division-actions">
                            <Button
                              type="text"
                              size="small"
                              icon={<ArrowUpOutlined />}
                              disabled={disabled || dIdx === 0}
                              onClick={() => handleMoveDepartment(div.id, dIdx, -1)}
                              aria-label={`Move ${dept.name} earlier`}
                            />
                            <Button
                              type="text"
                              size="small"
                              icon={<ArrowDownOutlined />}
                              disabled={disabled || dIdx === div.departments.length - 1}
                              onClick={() => handleMoveDepartment(div.id, dIdx, 1)}
                              aria-label={`Move ${dept.name} later`}
                            />
                            <Button
                              type="text"
                              size="small"
                              icon={<DeleteOutlined />}
                              onClick={() => handleRemoveDepartment(div.id, dept.id)}
                              aria-label={`Remove ${dept.name}`}
                            />
                          </div>
                        </div>
                      ))}
                      <div className="welcome-stage-row">
                        <span className="welcome-stage-num" />
                        <Input
                          placeholder="New stage name"
                          aria-label={`New stage for ${div.name}`}
                          value={newDeptInputs[div.id] || ''}
                          onChange={(e) => setNewDeptInputs((prev) => ({ ...prev, [div.id]: e.target.value }))}
                          onPressEnter={() => handleAddDepartment(div.id)}
                        />
                        <Button icon={<PlusOutlined />} onClick={() => handleAddDepartment(div.id)}>
                          Add stage
                        </Button>
                      </div>
                    </div>
                  )}

                  {stranding && (
                    <>
                      <div className="welcome-stage-group">
                        <span className="company-settings-field-label">Strands entering stranding</span>
                        {stranding.inputStrands.map((strand, sIdx) => (
                          <div key={sIdx} className="welcome-stage-row">
                            <span className="welcome-stage-num">{sIdx + 1}</span>
                            <Input
                              value={strand}
                              onChange={(e) => handleUpdateStrand(div.id, sIdx, e.target.value)}
                              aria-label={`${div.name} strand ${sIdx + 1}`}
                            />
                            <Button
                              type="text"
                              size="small"
                              icon={<DeleteOutlined />}
                              disabled={disabled || stranding.inputStrands.length <= 1}
                              onClick={() => handleRemoveStrand(div.id, sIdx)}
                              aria-label={`Remove strand ${sIdx + 1}`}
                            />
                          </div>
                        ))}
                        <div className="welcome-stage-row">
                          <span className="welcome-stage-num" />
                          <Input
                            placeholder="New strand name"
                            aria-label={`New strand for ${div.name}`}
                            value={newStrandInputs[div.id] || ''}
                            onChange={(e) => setNewStrandInputs((prev) => ({ ...prev, [div.id]: e.target.value }))}
                            onPressEnter={() => handleAddStrand(div.id)}
                          />
                          <Button icon={<PlusOutlined />} onClick={() => handleAddStrand(div.id)}>
                            Add strand
                          </Button>
                        </div>
                      </div>

                      <div className="welcome-fields">
                        <SettingsField label="Stranding department">
                          {(id) => (
                            <Input
                              id={id}
                              value={stranding.strandingDepartment}
                              onChange={(e) => patchStranding({ strandingDepartment: e.target.value })}
                            />
                          )}
                        </SettingsField>
                        <SettingsField label="Bundle output">
                          {(id) => (
                            <Input
                              id={id}
                              value={stranding.bundleOutput}
                              onChange={(e) => patchStranding({ bundleOutput: e.target.value })}
                            />
                          )}
                        </SettingsField>
                        <SettingsField label="Final stage">
                          {(id) => (
                            <Input
                              id={id}
                              value={stranding.finalStage}
                              onChange={(e) => patchStranding({ finalStage: e.target.value })}
                            />
                          )}
                        </SettingsField>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </section>
    </ConfigProvider>
  );
};

export default WelcomeDivisionSettings;
