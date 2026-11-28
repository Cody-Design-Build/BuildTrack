import { definePlugin } from '../sdk';
import base from './base';
import { HistoryButton } from './HistoryPanel';

export default definePlugin({
  ...base,
  recordActions: [{ id: 'history', order: 100, component: HistoryButton }],
});
