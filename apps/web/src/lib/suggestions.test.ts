import { describe, expect, it } from "vitest";

import { buildSuggestionResolutionEmail } from "./suggestions";

describe("buildSuggestionResolutionEmail", () => {
  it("builds accepted email including optional resolution note", () => {
    const email = buildSuggestionResolutionEmail({
      treeName: "Alder Family",
      targetLabel: "Clara Alder",
      decision: "accepted",
      resolverLabel: "Arthur Alder",
      originalMessage: "Birth year should be 1894, not 1896.",
      resolutionNote: "Checked the 1900 census and updated it — thanks!",
      targetUrl: "https://archive.example/trees/t1/people/p1",
    });

    expect(email.subject).toBe('Your suggestion for "Alder Family" was accepted');
    expect(email.text).toContain("Arthur Alder accepted your suggestion for Clara Alder");
    expect(email.text).toContain("Birth year should be 1894, not 1896.");
    expect(email.text).toContain("Checked the 1900 census and updated it — thanks!");
    expect(email.text).toContain("https://archive.example/trees/t1/people/p1");
    expect(email.html).toContain("Checked the 1900 census and updated it — thanks!");
  });

  it("builds declined email cleanly when no resolution note is provided", () => {
    const email = buildSuggestionResolutionEmail({
      treeName: "Alder Family",
      targetLabel: "the archive",
      decision: "rejected",
      resolverLabel: "admin@example.com",
      originalMessage: "Merge the two cottages.",
      resolutionNote: null,
      targetUrl: "https://archive.example/trees/t1/suggestions",
    });

    expect(email.subject).toBe('Your suggestion for "Alder Family" was declined');
    expect(email.text).toContain("declined your suggestion for the archive");
    expect(email.text).not.toContain("Note from");
    expect(email.html).toContain("View in archive");
  });
});
