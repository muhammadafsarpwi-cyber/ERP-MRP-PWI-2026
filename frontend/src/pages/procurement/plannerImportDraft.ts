export interface PlannerImportDraft {
  planner: 'pe-liner' | 'nipple';
  companyId: string;
  division: { id: string; code: string; name: string };
  warehouse: { id: string; warehouseCode: string; name: string; divisionId: string };
  title: string;
  requiredDate: string;
  lines: Array<{
    itemId: string;
    itemCode: string;
    itemName: string;
    uomId: string;
    uomCode: string;
    quantity: number;
  }>;
}

export type PlannerProcurementRouteState = {
  plannerImportDraft?: PlannerImportDraft;
  plannerRequisitionCode?: string;
};

export const plannerImportNote = (planner: PlannerImportDraft['planner']) =>
  `[Planner: ${planner === 'pe-liner' ? 'PE Liner' : 'Nipple'}]`;
