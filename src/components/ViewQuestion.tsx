import { z } from 'zod';
import { AgentReply } from './AgentReply';

const choices = z
  .array(
    z
      .string()
      .trim()
      .min(1)
      .max(100)
      .regex(/^[^\r\n]+$/),
  )
  .min(2)
  .max(4);

// Only present choices. Selecting one fills the normal composer and never sends.
export function viewQuestion(text: string) {
  const match = /\n```view-options\s*\n([^`]{1,600})\n```\s*$/.exec(text);
  if (!match || !text.slice(0, match.index).trim()) return;
  try {
    const options = choices.parse(JSON.parse(match[1]));
    if (new Set(options).size === options.length) return { question: text.slice(0, match.index).trim(), options };
  } catch {
    /* Show incomplete and invalid suggestions as ordinary chat. */
  }
}

export function ViewQuestion({
  value,
  choose,
}: {
  value: NonNullable<ReturnType<typeof viewQuestion>>;
  choose?: (answer: string) => void;
}) {
  return (
    <>
      <AgentReply text={value.question} />
      <div className="mt-2 flex flex-wrap gap-2">
        {value.options.map((option) =>
          choose ? (
            <button
              className="btn whitespace-normal text-left"
              type="button"
              key={option}
              onClick={() => choose(option)}
            >
              {option}
            </button>
          ) : (
            <span key={option} className="text-sm text-muted-foreground">
              {option}
            </span>
          ),
        )}
      </div>
    </>
  );
}
