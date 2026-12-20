import { proxyWorkspace } from "@/lib/workspace-proxy";

export const runtime = "nodejs";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ threadId: string }> },
) {
  return proxyWorkspace(request, (await params).threadId, "pdf");
}

export const PUT = GET;
