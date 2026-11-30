import { hasRawWord, isRawMaterialName } from './rawMaterialName';

describe('rawMaterialName', () => {
  it('matches raw material names as whole words', () => {
    expect(hasRawWord('Raw Material Store')).toBe(true);
    expect(isRawMaterialName('Raw Material (RM)')).toBe(true);
    expect(isRawMaterialName('SPI RM Store')).toBe(true);
    expect(isRawMaterialName('rm-002-spi')).toBe(true);
  });

  it('does not match words that merely contain the letters', () => {
    expect(hasRawWord('Wire Drawing')).toBe(false);
    expect(isRawMaterialName('Wire Drawing')).toBe(false);
    expect(isRawMaterialName('Spoke Forming')).toBe(false);
    expect(isRawMaterialName('Department Performance')).toBe(false);
    expect(isRawMaterialName('FG-WH-01')).toBe(false);
    expect(isRawMaterialName(null)).toBe(false);
  });
});
