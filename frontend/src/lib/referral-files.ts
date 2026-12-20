export type ReferralOutput = { path: string; name: string };

export function isReferralOutputPath(path: unknown): path is string {
  return typeof path === "string" && /^resources\/[a-z0-9][\w.-]*\.json$/i.test(path);
}

export function referralFilesUrl(threadId: string, path?: string): string {
  const endpoint = `/api/referrals/${threadId}/files`;
  return path ? `${endpoint}?${new URLSearchParams({ path })}` : endpoint;
}

export function referralAssistantText(text: string): string {
  const resource = /"resourceType"\s*:\s*"|xmlns=["']https?:\/\/hl7\.org\/fhir/i;
  const storage = /file:\/\/|\bworkspace\b|\/api\/referrals\/[\w-]+\/files\b/i;
  const path = /(?:^|[\s`"'(\[])\/(?:workspace|uploads|download|resources)\b|(?:^|[\s`"'(\[])(?:\/[\w.-]+){2,}|(?:^|[\s`"'(\[])[\w.-]+\/[\w.-]+\.(?:json|pdf|zip|tar\.gz)\b/im;

  if (resource.test(text)) return "";
  const prose = text
    .replace(/\s+in (?:the |this |your )?workspace:(?=\s|$)/gi, ".")
    .replace(/\s+in (?:the |this |your )?workspace(?=[.!?]|$)/gi, "")
    .split("\n")
    .filter((line) => !storage.test(line) && !path.test(line))
    .join("\n");
  return prose.replace(/(?:^|[.!?]\s+|\n)\s*(?:(?:Please\s+)?(?:Open|See|Use|Go to)\s+(?:the\s+)?\*{0,2}(?:Referral files|Outputs)\*{0,2}|You can (?:view|copy|download)\b[^.!?\n]*\b(?:files|Outputs)\b)[^.!?\n]*[.!?]?/gi,
    (sentence) => /^[.!?]/.test(sentence) ? sentence[0] : "",
  ).trim();
}
