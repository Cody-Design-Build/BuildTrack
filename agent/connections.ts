import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { httpsOrigin } from "./installation.ts";

type Credential = (id: string) => Promise<{ token: string; company: string }>;

export async function connectionRead(
  origin: string,
  id: string,
  credential: Credential,
  input: unknown,
) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw Error("Invalid request");
  const { tool, params } = input as Record<string, unknown>;
  if (
    typeof tool !== "string" ||
    !/^[A-Za-z0-9_-]{1,100}$/.test(tool) ||
    typeof params !== "string" ||
    params.length > 4096
  )
    throw Error("Invalid request");
  const args: unknown = JSON.parse(params);
  if (!args || typeof args !== "object" || Array.isArray(args))
    throw Error("Invalid arguments");
  const endpoint = new URL("/api/connections/reads", httpsOrigin(origin));
  const client = new Client(
    { name: "buildtrack-connections", version: "1" },
    { versionNegotiation: { mode: "auto" } },
  );
  const transport = new StreamableHTTPClientTransport(endpoint, {
    fetch: async (input, init) => {
      const request = new Request(input, init);
      if (request.url !== endpoint.href) throw Error("Invalid destination");
      const { token, company } = await credential(id);
      request.headers.set("Authorization", "Bearer " + token);
      request.headers.set("x-buildtrack-company", company);
      return fetch(request, {
        redirect: "error",
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(40000)]),
      });
    },
  });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    if (tool === "list")
      return JSON.stringify(
        tools.map(({ name, inputSchema }) => ({ name, inputSchema })),
      );
    if (!tools.some((t) => t.name === tool)) throw Error("Unavailable");
    const result = await client.callTool({
      name: tool,
      arguments: args as Record<string, unknown>,
    });
    if (result.isError) throw Error("Unavailable");
    const text = JSON.stringify(result.content);
    if (text.length > 64000) throw Error("Narrow the request");
    return text;
  } finally {
    await client.close();
  }
}
