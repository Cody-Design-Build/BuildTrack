import { useState } from 'react';
import {
  defineCollection,
  fieldDefinitionSchema,
  type Collection,
  type FieldDefinition,
} from '../custom-collections';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { CollectionReview, selectClass } from './CollectionReview';

const types = {
  text: 'Text',
  number: 'Number',
  date: 'Date',
  currency: 'Currency',
  select: 'Selection',
  job: 'Job',
  employee: 'Employee',
  collection: 'Collection',
};
const blank: FieldDefinition = { name: '', type: 'text' };
export function CollectionDesigner({
  initialName,
  initialDefinitions,
  collections,
  collection,
  onClose,
  onSaved,
}: {
  initialName?: string;
  initialDefinitions?: FieldDefinition[];
  collections: Collection[];
  collection?: Collection;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const [name, setName] = useState(collection?.name ?? initialName ?? '');
  const fixed = collection?.definitions.length ?? 0;
  const [fields, setFields] = useState<FieldDefinition[]>(
    () => initialDefinitions ?? [...(collection?.definitions ?? []), blank],
  );
  const targets = collections.filter((item) => item.id !== collection?.id);
  const names = fields.map((f) => f.name.trim().toLowerCase());
  const clean = fields.map((f) => ({
    ...f,
    name: f.name.trim(),
    ...(f.options ? { options: f.options.map((x) => x.trim()) } : {}),
  }));
  const invalid =
    !name.trim() ||
    name.trim().length > 80 ||
    fields.length <= fixed ||
    fields.length > 12 ||
    new Set(names).size !== fields.length ||
    clean.some(
      (f, i) =>
        !fieldDefinitionSchema.safeParse(f).success ||
        (i >= fixed && f.type === 'collection' && !targets.some((c) => c.id === f.target)),
    );
  function replace(i: number, field: FieldDefinition) {
    setFields(fields.map((f, j) => (i === j ? field : f)));
  }
  return (
    <CollectionReview
      title={collection ? 'Add fields' : 'New collection'}
      description={
        collection
          ? 'Existing fields stay fixed. New fields start blank for existing records. Everyone who can read this collection can see its new fields.'
          : 'Choose up to 12 unique fields. Only owners have access until a role is granted access in Permissions. Field names and types stay fixed after creation.'
      }
      invalid={invalid}
      onClose={onClose}
      save={async () => onSaved(await defineCollection(name.trim(), clean, collection?.id))}
    >
      {(review) => (
        <>
          {review || collection ? (
            <strong>{name}</strong>
          ) : (
            <label>
              Collection name
              <Input maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
            </label>
          )}
          {fields.map((field, i) =>
            review || i < fixed ? (
              <div key={i}>
                <b>{field.name}</b> · {types[field.type]} {field.options?.join(' · ')}{' '}
                {field.type === 'collection' &&
                  (targets.find((c) => c.id === field.target)?.name ?? 'Unavailable collection')}
                {collection && i >= fixed && ' (new)'}
              </div>
            ) : (
              <div className="grid min-w-0 gap-2 border-t pt-2" key={i}>
                <div className="flex flex-wrap items-end gap-2">
                  <label className="min-w-28 flex-1">
                    Field {i + 1}
                    <Input
                      maxLength={60}
                      value={field.name}
                      onChange={(e) => replace(i, { ...field, name: e.target.value })}
                    />
                  </label>
                  <label>
                    Type
                    <select
                      className={selectClass}
                      aria-label={'Type ' + (i + 1)}
                      value={field.type}
                      onChange={(e) =>
                        replace(i, { name: field.name, type: e.target.value as FieldDefinition['type'] })
                      }
                    >
                      {Object.entries(types).map(([value, label]) => (
                        <option key={value} value={value} disabled={value === 'collection' && !targets.length}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  {fields.length > fixed + 1 && (
                    <Button
                      variant="outline"
                      aria-label={'Remove field ' + (i + 1)}
                      onClick={() => setFields(fields.filter((_, j) => i !== j))}
                    >
                      Remove
                    </Button>
                  )}
                </div>
                {field.type === 'select' && (
                  <label>
                    Choices (2–40, one per line)
                    <textarea
                      className={selectClass}
                      rows={3}
                      value={field.options?.join('\n') ?? ''}
                      onChange={(e) => replace(i, { ...field, options: e.target.value.split('\n') })}
                    />
                  </label>
                )}
                {field.type === 'collection' && (
                  <label>
                    Linked collection
                    <select
                      className={selectClass}
                      value={field.target ?? ''}
                      onChange={(e) => replace(i, { ...field, target: e.target.value })}
                    >
                      <option value="">Choose a collection</option>
                      {targets.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            ),
          )}
          {!review && fields.length < 12 && (
            <Button variant="outline" onClick={() => setFields([...fields, blank])}>
              Add field
            </Button>
          )}
          {invalid && !review && (
            <p className="text-muted-foreground">
              Use unique names and choices, and choose a target for each linked collection.
            </p>
          )}
        </>
      )}
    </CollectionReview>
  );
}
