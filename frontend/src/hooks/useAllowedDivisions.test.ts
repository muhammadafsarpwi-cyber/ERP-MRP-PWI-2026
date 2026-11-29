import { enforceAllowedDivision, readUserDefaultDivisionId, resolveDefaultDivisionId } from './useAllowedDivisions';

const SPD = { id: 'spd', name: 'Spoke Division', divisionCode: 'DIV-SPD' };
const CCD = { id: 'ccd', name: 'Control Cable Division', divisionCode: 'DIV-CCD' };
const NB = { id: 'nb', name: 'NB Division', divisionCode: 'DIV-NB' };

describe('Standard Division rule', () => {
  afterEach(() => localStorage.clear());

  it('never resolves to "All Divisions" when divisions exist', () => {
    expect(resolveDefaultDivisionId([SPD, CCD, NB])).toBeDefined();
    expect(resolveDefaultDivisionId([])).toBeUndefined();
  });

  it('one allowed division → that division', () => {
    expect(resolveDefaultDivisionId([NB])).toBe('nb');
    expect(resolveDefaultDivisionId([NB], 'spd')).toBe('nb'); // a default outside the scope is ignored
  });

  it('several divisions → the user\'s own default division when it is allowed', () => {
    expect(resolveDefaultDivisionId([SPD, CCD, NB], 'ccd')).toBe('ccd');
  });

  it('several divisions, no usable user default → Spoke Division', () => {
    expect(resolveDefaultDivisionId([CCD, NB, SPD])).toBe('spd');
    expect(resolveDefaultDivisionId([CCD, NB, SPD], 'unknown')).toBe('spd');
  });

  it('several divisions without Spoke → first by division code', () => {
    expect(resolveDefaultDivisionId([NB, CCD])).toBe('ccd');
  });

  it('enforceAllowedDivision keeps an allowed choice and replaces anything else with the default', () => {
    expect(enforceAllowedDivision('ccd', [SPD, CCD], 'spd')).toBe('ccd');
    expect(enforceAllowedDivision(undefined, [SPD, CCD], 'spd')).toBe('spd');
    expect(enforceAllowedDivision('nb', [SPD, CCD], 'spd')).toBe('spd');
  });

  it('reads the user default division from the stored profile', () => {
    expect(readUserDefaultDivisionId()).toBeUndefined();
    localStorage.setItem('erp_user', JSON.stringify({ id: 'u1', defaultDivisionId: 'ccd' }));
    expect(readUserDefaultDivisionId()).toBe('ccd');
    localStorage.setItem('erp_user', 'not json');
    expect(readUserDefaultDivisionId()).toBeUndefined();
  });
});
