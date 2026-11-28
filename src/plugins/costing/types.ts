// Cost codes: the buckets job costing totals by. Budget lines, bills, bids and expenses point at one.

export interface CostCode {
  id: string;
  number: string; // "08"
  name: string; // "Plumbing"
}

/** The usual cost codes for a design-build job. */
export const DEFAULT_COST_CODES: CostCode[] = [
  { id: 'cc-project-management', number: '01', name: 'Project Management' },
  { id: 'cc-design-permits', number: '02', name: 'Design & Permits' },
  { id: 'cc-demolition', number: '03', name: 'Demolition' },
  { id: 'cc-site-work', number: '04', name: 'Site Work' },
  { id: 'cc-foundation-structure', number: '05', name: 'Foundation & Structure' },
  { id: 'cc-framing', number: '06', name: 'Framing' },
  { id: 'cc-roofing', number: '07', name: 'Roofing' },
  { id: 'cc-windows-doors', number: '08', name: 'Windows & Doors' },
  { id: 'cc-plumbing', number: '09', name: 'Plumbing' },
  { id: 'cc-hvac', number: '10', name: 'HVAC' },
  { id: 'cc-electrical', number: '11', name: 'Electrical' },
  { id: 'cc-insulation', number: '12', name: 'Insulation' },
  { id: 'cc-drywall', number: '13', name: 'Drywall' },
  { id: 'cc-tile', number: '14', name: 'Tile' },
  { id: 'cc-cabinets-finishes', number: '15', name: 'Cabinets & Finishes' },
  { id: 'cc-flooring', number: '16', name: 'Flooring' },
  { id: 'cc-painting', number: '17', name: 'Painting' },
  { id: 'cc-fixtures', number: '18', name: 'Fixtures' },
  { id: 'cc-general', number: '99', name: 'General' },
];
