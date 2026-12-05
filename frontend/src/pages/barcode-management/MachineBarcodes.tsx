import React from 'react';
import EntityBarcodeList from './EntityBarcodeList';
import { BarcodeEntityType } from './types';

const MachineBarcodes: React.FC = () => (
  <EntityBarcodeList entityType={BarcodeEntityType.MACHINE} title="Machine Barcodes" />
);

export default MachineBarcodes;
