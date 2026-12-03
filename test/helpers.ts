import deploymentFixture from "./fixtures/deployment.json";

export interface Call {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
  form: FormData | undefined;
}

export interface MockOptions {
  jwtTtl?: number;
  maxFileCount?: number;
  present?: Set<string>;
  deployments?: unknown[];
}

export function makeJwt(claims: Record<string, unknown>): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none" })}.${encode(claims)}.signature`;
}

export function success(result: unknown, status = 200): Response {
  return new Response(JSON.stringify({ success: true, errors: [], messages: [], result }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export function failure(status: number, code?: number, message = "error"): Response {
  const errors = code === undefined ? [] : [{ code, message }];
  return new Response(JSON.stringify({ success: false, errors, messages: [], result: null }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export function createMockApi(options: MockOptions = {}) {
  const calls: Call[] = [];
  const overrides: ((call: Call) => Response | undefined)[] = [];
  const present = options.present ?? new Set<string>();
  let tokensIssued = 0;

  const mockFetch = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    const call: Call = {
      method: init.method ?? "GET",
      path: url.pathname.replace("/client/v4", ""),
      headers: Object.fromEntries(new Headers(init.headers).entries()),
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      form: init.body instanceof FormData ? init.body : undefined,
    };
    calls.push(call);

    for (const override of overrides) {
      const response = override(call);
      if (response) return response;
    }

    if (call.method === "GET" && call.path.endsWith("/upload-token")) {
      tokensIssued += 1;
      const now = Math.floor(Date.now() / 1000);
      return success({
        jwt: makeJwt({
          iat: now,
          exp: now + (options.jwtTtl ?? 1800),
          max_file_count_allowed: options.maxFileCount ?? 20000,
          n: tokensIssued,
        }),
      });
    }
    if (call.path === "/pages/assets/check-missing") {
      const hashes = (call.body as { hashes: string[] }).hashes;
      return success(hashes.filter((hash) => !present.has(hash)));
    }
    if (call.path === "/pages/assets/upload") {
      const items = call.body as { key: string }[];
      for (const item of items) present.add(item.key);
      return success({ successful_key_count: items.length, unsuccessful_keys: [] });
    }
    if (call.path === "/pages/assets/upsert-hashes") {
      return success(null);
    }
    if (call.method === "GET" && call.path.endsWith("/deployments")) {
      return success(options.deployments ?? []);
    }
    if (call.method === "POST" && call.path.endsWith("/deployments")) {
      return new Response(JSON.stringify(deploymentFixture), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("not found", { status: 404 });
  };

  return {
    calls,
    overrides,
    present,
    fetch: mockFetch as typeof fetch,
    callsTo: (path: string) => calls.filter((call) => call.path === path || call.path.endsWith(path)),
  };
}

export const baseOptions = {
  accountId: "acc",
  projectName: "proj",
  apiToken: "api-token",
  retryDelayMs: 0,
};
