import { isReferralOutputPath } from "@/lib/referral-files";
import { ReferralDetail } from "@/components/referral-detail";

export default async function ReferralDetailPage({
  params,
  searchParams,
}: PageProps<"/referrals/[threadId]">) {
  const { threadId } = await params;
  const { output } = await searchParams;
  return <ReferralDetail threadId={threadId} initialOutput={isReferralOutputPath(output) ? output : undefined} />;
}
