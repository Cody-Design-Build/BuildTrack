import { Navigate } from 'react-router-dom';
import { definePlugin } from '../sdk';
import base from './base';

const LegacyFilesRedirect = () => <Navigate to="/documents?view=attached" replace />;

export default definePlugin({
  ...base,
  routes: [
    { path: '/files', component: LegacyFilesRedirect },
  ],
});
