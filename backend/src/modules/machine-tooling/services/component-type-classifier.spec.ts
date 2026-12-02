import { classifyComponentType } from './component-type-classifier';
import { ComponentType } from '../entities/machine-component.entity';
import { normalizeComponentType } from './machine-component.service';
import { ToolLifecycleService } from './tool-lifecycle.service';

describe('M9 - component type from the Item Master', () => {
  it('uses the item type first', () => {
    expect(classifyComponentType('BELT')).toBe(ComponentType.BELT);
    expect(classifyComponentType('Bobbin')).toBe(ComponentType.BOBBIN);
    expect(classifyComponentType('BEARINGS')).toBe(ComponentType.BEARING);
    expect(classifyComponentType('DIE')).toBe(ComponentType.DIE);
    expect(classifyComponentType('TOOLS')).toBe(ComponentType.TOOLING);
  });

  it('falls back to whole words of the category name or code', () => {
    expect(classifyComponentType('OTHER', 'V Belts')).toBe(ComponentType.BELT);
    expect(classifyComponentType('TOOLS', 'Dies & Punches')).toBe(ComponentType.DIE);
    expect(classifyComponentType(null, null, 'BRG')).toBe(ComponentType.SPARE_CONSUMABLE);
    expect(classifyComponentType('OTHER', 'Tooling')).toBe(ComponentType.TOOLING);
  });

  it('does not guess from fragments of other words (no keyword matching)', () => {
    // "Studies" or "Belted" are not the words Die / Belt.
    expect(classifyComponentType('OTHER', 'Studies')).toBe(ComponentType.SPARE_CONSUMABLE);
    expect(classifyComponentType('CONSUMABLE', 'Belted Supplies')).toBe(ComponentType.SPARE_CONSUMABLE);
  });

  it('treats spare and consumable types as Spare / Consumable', () => {
    expect(classifyComponentType('SPARE_PART')).toBe(ComponentType.SPARE_CONSUMABLE);
    expect(classifyComponentType('CHAIN')).toBe(ComponentType.SPARE_CONSUMABLE);
    expect(classifyComponentType('CONSUMABLE', 'Lubricants')).toBe(ComponentType.SPARE_CONSUMABLE);
  });

  it('keeps the specific classes when a component is saved again', () => {
    for (const t of ['BELT', 'BOBBIN', 'BEARING', 'DIE']) expect(normalizeComponentType(t)).toBe(t);
    expect(normalizeComponentType('MOULD')).toBe(ComponentType.TOOLING);
    expect(normalizeComponentType('CHAIN')).toBe(ComponentType.SPARE_CONSUMABLE);
  });
});

describe('M8 - tool lifecycle startup', () => {
  it('does not recalculate every linked tool run on boot', async () => {
    const service = Object.create(ToolLifecycleService.prototype) as ToolLifecycleService;
    const query = jest.fn(async (text: string) =>
      text.includes('information_schema.columns') && text.includes("'lifecycle_status'")
        ? [{}, {}, {}, {}, {}]
        : [],
    );
    Object.assign(service as any, {
      logger: { log: jest.fn(), warn: jest.fn() },
      changeRepo: { manager: { query } },
    });
    const recalc = jest.spyOn(service, 'recalculateLinkedToolRuns').mockResolvedValue({} as any);
    await service.onModuleInit();
    expect(recalc).not.toHaveBeenCalled();
  });
});
