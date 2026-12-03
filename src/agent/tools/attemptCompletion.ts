import type { ToolPreparer } from "./types";

const maxSummaryLength = 4_000;

export const prepareAttemptCompletion: ToolPreparer = ({ result }) => ({
  async run() {
    const summary = typeof result === "string" ? result.trim() : "";
    if (!summary) {
      return { ok: false, output: "attempt_completion requires a non-empty result string." };
    }
    if (summary.length > maxSummaryLength) {
      return {
        ok: false,
        output: `Completion summaries must be ${maxSummaryLength} characters or fewer.`,
      };
    }
    if (/(?![\t\r\n])\p{Cc}/u.test(summary)) {
      return {
        ok: false,
        output: "Completion summaries may contain tabs and line breaks, but no other controls.",
      };
    }
    return { ok: true, output: summary };
  },
});
