import { AGENT_SERVER_URL } from "@/lib/referrals";

const THREAD_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export async function proxyWorkspace(
  request: Request,
  threadId: string,
  endpoint: "pdf" | "files",
): Promise<Response> {
  if (!THREAD_ID.test(threadId)) {
    return Response.json({ error: "Invalid referral." }, { status: 400 });
  }

  const origin = process.env.LANGGRAPH_INTERNAL_API_URL ?? AGENT_SERVER_URL;
  const url = new URL(`/stream/referrals/${threadId}/${endpoint}`, origin);
  url.search = new URL(request.url).search;
  const headers = new Headers();
  for (const key of ["content-type", "range", "if-range"]) {
    const value = request.headers.get(key);
    if (value) headers.set(key, value);
  }

  const init: RequestInit & { duplex?: "half" } = {
    method: request.method,
    headers,
    cache: "no-store",
    signal: request.signal,
  };
  if (request.method === "PUT") {
    init.body = request.body;
    init.duplex = "half";
  }

  try {
    const upstream = await fetch(url, init);
    const forwarded = new Headers({ "Cache-Control": "private, no-store" });
    for (const key of ["content-type", "content-disposition", "content-range", "accept-ranges", "x-content-type-options"]) {
      const value = upstream.headers.get(key);
      if (value) forwarded.set(key, value);
    }
    return new Response(upstream.body, { status: upstream.status, headers: forwarded });
  } catch {
    return Response.json({ error: "Referral files are unavailable." }, { status: 502 });
  }
}
