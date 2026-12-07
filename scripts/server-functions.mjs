// The server's functions: each bundle in api/ and the source it is built from. Read by
// scripts/build-agent.mjs, which builds them.
export const FUNCTIONS = {
  'api/_agent.mjs': 'src/agent/http.ts',
  'api/_pdf.mjs': 'src/documents/server/http.ts',
  'api/_share.mjs': 'src/share/http.ts',
};
