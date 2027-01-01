import { composedViewSchema, type ComposedView } from '../composition';
import { agentViewSchema, type AgentView } from '../agent-view';
import { AgentReply } from './AgentReply';

const suggestionSchema = agentViewSchema.or(composedViewSchema);
type Suggestion = AgentView | ComposedView;

// Only a complete, trailing definition becomes a button. Never execute model output on render or replay.
export function parseAgentSuggestion(text: string) {
  const fence = /(?:^|\n)```agent-view[ \t]*\r?\n([^`]{1,4096})\r?\n```\s*$/.exec(text);
  if (!fence) return;
  try {
    const view = suggestionSchema.safeParse(JSON.parse(fence[1]));
    if (view.success) return { text: text.slice(0, fence.index).trimEnd(), view: view.data };
  } catch {
    /* A partial or malformed response remains ordinary chat text. */
  }
}

type Props = {
  text: string;
  open: (view: Suggestion) => void;
  replace?: (view: Suggestion) => void;
};

export function AgentViewSuggestion({ text, open, replace }: Props) {
  const suggestion = parseAgentSuggestion(text);
  if (!suggestion) return <AgentReply text={text} />;
  const { view } = suggestion;
  return (
    <>
      {suggestion.text && <AgentReply text={suggestion.text} />}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" className="btn" onClick={() => open(view)}>
          Open {view.title}
        </button>
        {replace && (
          <button type="button" className="btn" onClick={() => replace(view)}>
            Replace current tab
          </button>
        )}
      </div>
    </>
  );
}
