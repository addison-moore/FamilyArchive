import { renderBrandedEmail } from "@familyarchive/shared";

export interface SuggestionResolutionEmailInput {
  treeName: string;
  targetLabel: string;
  decision: "accepted" | "rejected";
  resolverLabel: string;
  originalMessage: string;
  resolutionNote: string | null;
  targetUrl: string;
}

/**
 * Compose plain-text and HTML notification sent to a suggestion's submitter
 * when an archive admin accepts or rejects it.
 */
export function buildSuggestionResolutionEmail(input: SuggestionResolutionEmailInput): {
  subject: string;
  text: string;
  html: string;
} {
  const {
    treeName,
    targetLabel,
    decision,
    resolverLabel,
    originalMessage,
    resolutionNote,
    targetUrl,
  } = input;
  const heading =
    decision === "accepted"
      ? `Your suggestion for "${treeName}" was accepted`
      : `Update on your suggestion for "${treeName}"`;
  const subject =
    decision === "accepted"
      ? `Your suggestion for "${treeName}" was accepted`
      : `Your suggestion for "${treeName}" was declined`;

  const lead =
    decision === "accepted"
      ? `${resolverLabel} accepted your suggestion for ${targetLabel} in "${treeName}".`
      : `${resolverLabel} declined your suggestion for ${targetLabel} in "${treeName}".`;

  const textParts = [lead, `Your suggestion:\n${originalMessage}`];
  const bodyLines = [lead, `Your suggestion: “${originalMessage}”`];
  if (resolutionNote) {
    textParts.push(`Note from ${resolverLabel}:\n${resolutionNote}`);
    bodyLines.push(`Note from ${resolverLabel}: “${resolutionNote}”`);
  }
  textParts.push(`Open in FamilyArchive:\n${targetUrl}`);

  return {
    subject,
    text: textParts.join("\n\n"),
    html: renderBrandedEmail({
      heading,
      bodyLines,
      cta: { label: "View in archive", url: targetUrl },
    }),
  };
}
