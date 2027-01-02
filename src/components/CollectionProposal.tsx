import { useState } from 'react';
import { z } from 'zod';
import { fieldDefinitionSchema, loadCollections, type Collection } from '../custom-collections';
import type { ComposedView } from '../composition';
import { AgentReply } from './AgentReply';
import { Button } from './ui/button';
import { CollectionDesigner } from './CollectionDesigner';

const schema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  definitions: z.array(fieldDefinitionSchema).min(1).max(12),
  collection: z.uuid().optional(),
});
export function parseCollectionProposal(text: string) {
  const match = /(?:^|\n)```collection-proposal[ \t]*\r?\n([^`]{1,12000})\r?\n```\s*$/.exec(text);
  if (!match) return;
  try {
    const value = schema.parse(JSON.parse(match[1]));
    if (value.definitions.some((f) => f.type === 'collection' && !f.target)) return;
    return { text: text.slice(0, match.index).trimEnd(), value };
  } catch {
    return;
  }
}

export function CollectionProposal({
  proposal,
  open,
}: {
  proposal: NonNullable<ReturnType<typeof parseCollectionProposal>>;
  open?: (view: ComposedView) => void;
}) {
  const [review, setReview] = useState<{ collections: Collection[]; collection?: Collection }>();
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string>();
  const [error, setError] = useState('');
  const { value } = proposal;
  async function start() {
    setError('');
    setBusy(true);
    try {
      const { owner, collections } = await loadCollections();
      if (!owner) throw Error();
      if (saved && open) {
        const current = collections.find((c) => c.id === saved);
        if (!current) throw Error();
        open({
          title: current.name,
          composition: {
            rows: [],
            connected: [
              {
                title: current.name,
                source: 'custom',
                collection: current.id,
                kind: 'table',
                measure: 'count',
                actions: ['create', 'edit'],
              },
            ],
          },
        });
        return;
      }
      const collection = collections.find((c) => c.id === value.collection);
      if (
        value.collection &&
        (!collection ||
          collection.name !== value.name ||
          collection.fields.length >= value.definitions.length ||
          collection.definitions.some((f, i) => JSON.stringify(f) !== JSON.stringify(value.definitions[i])))
      ) {
        setError('This collection has changed. Ask Agent for a new proposal.');
        return;
      }
      setReview({ collections, collection });
    } catch {
      setError('Cannot open this collection. Check your access and try again.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {proposal.text && <AgentReply text={proposal.text} />}
      <div data-agent-ui className="mt-2 space-y-2">
        {saved && <p role="status">Collection saved in Settings → Collections.</p>}
        {(!saved || open) && (
          <Button size="sm" variant="outline" disabled={busy} onClick={start}>
            {saved ? 'Open records' : value.collection ? 'Review new fields' : 'Review collection'}
          </Button>
        )}
        {error && <p role="alert">{error}</p>}
        {review && (
          <CollectionDesigner
            {...review}
            initialName={value.name}
            initialDefinitions={value.definitions}
            onClose={() => setReview(undefined)}
            onSaved={(id) => {
              setReview(undefined);
              setSaved(id);
            }}
          />
        )}
      </div>
    </>
  );
}
