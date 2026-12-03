import type { ToolPreparer } from "./types";

const maxQuestionLength = 2_000;
const maxAnswerLength = 8_000;
const truncationNotice = "\n[Answer truncated]";
const inputFailed = "Could not read the follow-up answer. Ask the user directly in your response.";

function boundAnswer(answer: string): string {
  if (answer.length <= maxAnswerLength) {
    return answer;
  }
  const prefix = answer.slice(0, maxAnswerLength - truncationNotice.length);
  return `${prefix.replace(/[\uD800-\uDBFF]$/u, "")}${truncationNotice}`;
}

export const prepareAskFollowup: ToolPreparer = ({ question: input }, context) => {
  const question =
    typeof input === "string" && input.length <= maxQuestionLength ? input.trim() : "";
  if (!question) {
    throw new Error(
      `ask_followup_question requires a non-empty question string of at most ${maxQuestionLength} characters.`,
    );
  }

  return {
    preview: question,
    async run() {
      const { signal } = context;
      const canceled = { ok: false, output: "Follow-up question canceled." };
      if (signal.aborted) {
        return canceled;
      }
      if (!context.askFollowup) {
        return {
          ok: false,
          output: "Follow-up input is unavailable. Ask the user directly in your response.",
        };
      }

      let onAbort: (() => void) | undefined;
      try {
        const aborted = new Promise<undefined>((resolve) => {
          onAbort = () => resolve(undefined);
          signal.addEventListener("abort", onAbort, { once: true });
        });
        const answer = await Promise.race([aborted, context.askFollowup(question, signal)]);
        if (signal.aborted) {
          return canceled;
        }
        return typeof answer === "string"
          ? { ok: true, output: boundAnswer(answer) }
          : { ok: false, output: inputFailed };
      } catch {
        return signal.aborted ? canceled : { ok: false, output: inputFailed };
      } finally {
        if (onAbort) {
          signal.removeEventListener("abort", onAbort);
        }
      }
    },
  };
};
