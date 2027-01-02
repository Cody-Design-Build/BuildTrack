// Use the app's React and router instances when mounting a review in the offline harness.
export { createElement as el } from 'react';
export { createRoot } from 'react-dom/client';
export { MemoryRouter, useLocation } from 'react-router-dom';
export { ActionReview } from '../src/components/ActionReview';
export { StoreProvider } from '../src/store';
export { ActiveViewProvider } from '../src/useActiveView';
export { SurfaceDestinations } from '../src/components/SurfaceDestinations';
