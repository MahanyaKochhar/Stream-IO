"use client";

import { useEffect, useState } from "react";
import { Copy, Download } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { referralFilesUrl, type ReferralOutput } from "@/lib/referral-files";
import { cn } from "@/lib/utils";

const outputActionStyle =
  "bg-stream-mist text-stream-navy hover:bg-stream-blue/15 focus-visible:border-stream-blue focus-visible:ring-stream-blue/30";

export function useReferralOutputs(threadId: string | null, refresh: number | null) {
  const [listing, setListing] = useState<{
    threadId: string;
    files: ReferralOutput[];
    error?: string;
  }>();

  useEffect(() => {
    if (!threadId || refresh === null) return;
    const controller = new AbortController();
    void fetch(referralFilesUrl(threadId), { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Outputs couldn’t be loaded.");
        const files = await response.json() as ReferralOutput[];
        if (!controller.signal.aborted) setListing({ threadId, files });
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setListing({ threadId, files: [], error: "Outputs couldn’t be loaded." });
        }
      });
    return () => controller.abort();
  }, [threadId, refresh]);

  return listing?.threadId === threadId ? listing : undefined;
}

export function ReferralOutputPreview({
  threadId,
  output,
}: {
  threadId: string;
  output: ReferralOutput;
}) {
  const [content, setContent] = useState<{ raw: string; formatted: string }>();
  const [error, setError] = useState<string>();
  const [status, setStatus] = useState("");
  const url = referralFilesUrl(threadId, output.path);

  useEffect(() => {
    const controller = new AbortController();
    void fetch(url, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const raw = await response.text();
        try {
          const formatted = JSON.stringify(JSON.parse(raw), null, 2);
          if (!controller.signal.aborted) setContent({ raw, formatted });
        } catch {
          if (!controller.signal.aborted) {
            setContent({ raw, formatted: raw });
            setError("This file contains invalid JSON.");
          }
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("The file couldn’t be opened.");
      });
    return () => controller.abort();
  }, [url]);

  async function copy() {
    if (!content) return;
    try {
      await navigator.clipboard.writeText(content.raw);
      setStatus("Copied file contents.");
    } catch {
      setStatus("Couldn’t copy the file.");
    }
  }

  return (
    <section aria-label={`Preview ${output.name}`} className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-100 p-2">
        <span className="min-w-0 flex-1 truncate px-1 text-sm font-medium">{output.name}</span>
        <Button type="button" size="sm" className={outputActionStyle} disabled={!content} onClick={() => void copy()}>
          <Copy aria-hidden="true" /> Copy
        </Button>
        <a href={url} download className={cn(buttonVariants({ size: "sm" }), outputActionStyle)}>
          <Download aria-hidden="true" /> Download
        </a>
      </div>
      {status && <p role="status" className="px-3 py-2 text-xs text-slate-600">{status}</p>}
      {error && <p role="alert" className="px-3 py-2 text-sm text-slate-600">{error}</p>}
      {content ? (
        <pre className="min-h-0 flex-1 overflow-auto bg-slate-50 p-3 text-xs leading-relaxed text-slate-800">
          {content.formatted}
        </pre>
      ) : !error && <p role="status" className="p-3 text-sm text-slate-600">Loading file…</p>}
    </section>
  );
}
