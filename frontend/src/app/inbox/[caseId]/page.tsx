import { redirect } from "next/navigation";

export default async function InboxCaseRedirectPage({
  params,
}: {
  params: Promise<{ caseId: string }>;
}) {
  const { caseId } = await params;
  redirect(`/recommendations/${encodeURIComponent(caseId)}`);
}
