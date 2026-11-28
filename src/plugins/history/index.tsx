import { History } from 'lucide-react';
import { definePlugin } from '../sdk';
import base from './base';
import { Changes } from './Changes';
import { HistoryButton } from '../../components/HistoryPanel';

export default definePlugin({
  ...base,
  nav: [{ to: '/changes', label: 'Changes', icon: History, group: 'insights', order: 20 }],
  routes: [{ path: '/changes', component: Changes }],
  recordActions: [{ id: 'history', order: 100, component: HistoryButton }],
});
