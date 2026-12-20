import { randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { isReferralOutputPath, type ReferralOutput } from "@/lib/referral-files";
import { proxyWorkspace } from "@/lib/workspace-proxy";

export const runtime = "nodejs";

const THREAD_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const outputRoot = resolve(process.cwd(), "../data/outputs");
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

async function outputDirectory(threadId: string) {
  const directory = join(outputRoot, threadId, "resources");
  await mkdir(directory, { recursive: true });
  if (await realpath(directory) !== directory) throw new Error("Invalid output directory.");
  return directory;
}

async function saveOutput(directory: string, path: string, upstream: Response) {
  const target = join(directory, basename(path));
  const content = await upstream.arrayBuffer();
  const staged = join(directory, `.${randomUUID()}.tmp`);
  try {
    await writeFile(staged, new Uint8Array(content), { flag: "wx", mode: 0o600 });
    await rename(staged, target);
  } finally {
    await unlink(staged).catch(() => {});
  }
  return content;
}

async function readOutput(request: Request, threadId: string, path: string) {
  const directory = await outputDirectory(threadId);
  const target = join(directory, basename(path));
  if (await realpath(target).catch(() => null) === target) {
    return new Uint8Array(await readFile(target));
  }
  const upstream = await proxyWorkspace(request, threadId, "files");
  if (!upstream.ok) return upstream;
  return await saveOutput(directory, path, upstream);
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ threadId: string }> },
) {
  const { threadId } = await params;
  if (!THREAD_ID.test(threadId)) return new Response("Invalid referral.", { status: 400 });
  const url = new URL(request.url);
  const path = url.searchParams.get("path");

  try {
    if (path !== null) {
      if (!isReferralOutputPath(path)) {
        return new Response("Output unavailable.", { status: 404 });
      }
      const content = await readOutput(request, threadId, path);
      if (content instanceof Response) return content;
      return new Response(content, {
        headers: {
          ...headers,
          "Content-Type": "application/json",
          "Content-Disposition": `attachment; filename="${basename(path)}"`,
        },
      });
    }

    const upstream = await proxyWorkspace(request, threadId, "files");
    if (!upstream.ok) return upstream;
    const files = (await upstream.json() as ReferralOutput[])
      .filter(({ path }) => isReferralOutputPath(path));
    if (files.length) {
      const directory = await outputDirectory(threadId);
      await Promise.all(files.map(async ({ path }) => {
        const fileUrl = new URL(url);
        fileUrl.searchParams.set("path", path);
        const response = await proxyWorkspace(
          new Request(fileUrl, { signal: request.signal }), threadId, "files",
        );
        if (!response.ok) throw new Error("Output unavailable.");
        await saveOutput(directory, path, response);
      }));
    }
    return Response.json(files, { headers });
  } catch {
    return new Response("Outputs couldn’t be loaded.", { status: 502, headers });
  }
}
