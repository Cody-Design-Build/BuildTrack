// The server's functions: each bundle in api/ and the source it is built from. Read by
// scripts/build-agent.mjs, which builds them, and scripts/dropbox-scopes.test.ts, which reads
// every source they bundle.
export const FUNCTIONS = { 'api/_agent.mjs': 'src/agent/http.ts', 'api/_pdf.mjs': 'src/documents/server/http.ts', 'api/_files.mjs': 'src/files-server/http.ts' };
