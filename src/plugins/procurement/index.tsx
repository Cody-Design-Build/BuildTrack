import { Package } from 'lucide-react';
import { definePlugin } from '../sdk';
import base from './base';
import { JobProcurement, ProjectProcurementSection, SupplierProcurementSection } from './JobProcurement';
import { ProcurementPage } from './ProcurementPage';

export default definePlugin({
  ...base,
  nav: [{ to: '/procurement', label: 'Procurement', icon: Package, group: 'operations', order: 40 }],
  routes: [{ path: '/procurement', component: ProcurementPage }],
  jobTabs: [{ id: 'procurement', label: 'Procurement', order: 75, component: JobProcurement }],
  projectSections: [{ id: 'procurement', order: 30, component: ProjectProcurementSection }],
  accountSections: [{ id: 'procurement', order: 30, component: SupplierProcurementSection }],
});
