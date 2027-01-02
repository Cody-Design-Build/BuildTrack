import { useEffect, useMemo, useState } from 'react';
import {
  collectionChoices,
  collectionDisplay,
  isLink,
  writeRow,
  type Collection,
  type CollectionRow,
  type Choice,
} from '../custom-collections';
import { useStore } from '../store';
import { Input } from './ui/input';
import { CollectionReview, selectClass } from './CollectionReview';

export function useCollectionLabels(collection?: Collection) {
  const {
    db: { jobs, team },
  } = useStore();
  const [lookup, setLookup] = useState<{ collection: Collection; choices: Choice[][] }>();
  useEffect(() => {
    if (!collection) return;
    let current = true;
    void collectionChoices(collection, { jobs, team }).then((choices) => {
      if (current) setLookup({ collection, choices });
    });
    return () => {
      current = false;
    };
  }, [collection, jobs, team]);
  return useMemo(() => {
    const choices = lookup && lookup.collection === collection ? lookup.choices : [];
    return {
      display: collection ? collectionDisplay(collection, choices) : () => '',
      choices: (index: number) => choices[index] ?? [],
    };
  }, [lookup, collection]);
}

export function CollectionRowEditor({
  collection,
  item,
  jobId,
  onClose,
  onSaved,
  remove = false,
}: {
  collection: Collection;
  item?: CollectionRow;
  jobId?: string;
  onClose: () => void;
  onSaved: () => void;
  remove?: boolean;
}) {
  const jobIndex = collection.definitions.findIndex((f) => f.type === 'job');
  const [values, setValues] = useState(
    () => item?.values ?? collection.definitions.map((_, i) => (i === jobIndex && jobId ? jobId : '')),
  );
  const { display, choices } = useCollectionLabels(collection);
  const restricted = (i: number) => item?.restricted?.includes(i);
  const permitted = remove ? !!item && collection.delete : item ? collection.update : collection.create;
  const changed = values.length !== collection.fields.length;
  const invalid = values.findIndex((value, i) => {
    if (!value || !collection.definitions[i]) return false;
    switch (collection.definitions[i].type) {
      case 'currency':
        return !/^-?\d+(\.\d{1,2})?$/.test(value);
      case 'number':
        return !/^-?\d+(\.\d+)?$/.test(value);
      case 'date':
        return !/^\d{4}-\d\d-\d\d$/.test(value);
      default:
        return false;
    }
  });
  function change(i: number, value: string) {
    setValues(values.map((v, j) => (j === i ? value : v)));
  }
  return (
    <CollectionReview
      title={remove ? 'Delete row' : item ? 'Edit row' : 'New row'}
      description={remove ? 'This permanently removes this row from ' + collection.name + '.' : collection.name}
      invalid={!permitted || changed || (!remove && (invalid >= 0 || !values.some((v) => v.trim())))}
      onClose={onClose}
      remove={remove}
      save={async () => {
        await writeRow(collection.id, item, remove ? null : values);
        onSaved();
      }}
    >
      {(review) => (
        <>
          {!permitted || changed ? (
            <p role="alert">The fields or your access changed. Close and refresh.</p>
          ) : (
            collection.definitions.map((field, i) => {
              const value = values[i];
              if (review || restricted(i))
                return (
                  <div key={i}>
                    <b>{field.name}</b>
                    <p className="whitespace-pre-wrap">
                      {restricted(i) ? 'Restricted link' : display(i, value) || '—'}
                    </p>
                  </div>
                );
              const options = choices(i);
              return (
                <label key={i}>
                  {field.name}
                  {isLink(field) || field.type === 'select' ? (
                    <select
                      className={selectClass}
                      aria-label={field.name}
                      value={value}
                      onChange={(e) => change(i, e.target.value)}
                    >
                      <option value="">None</option>
                      {value && !options.some((option) => option.id === value) && (
                        <option value={value} disabled>
                          Unavailable link
                        </option>
                      )}
                      {options.map(({ id, name }) => (
                        <option key={id} value={id}>
                          {name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <Input
                      type={field.type === 'date' ? 'date' : 'text'}
                      inputMode={['currency', 'number'].includes(field.type) ? 'decimal' : undefined}
                      maxLength={2000}
                      value={value}
                      onChange={(e) => change(i, e.target.value)}
                    />
                  )}
                </label>
              );
            })
          )}
          {invalid >= 0 && !remove && (
            <p role="alert">
              Enter a valid {collection.definitions[invalid].type} for {collection.fields[invalid]}. Use up to two
              decimal places for currency.
            </p>
          )}
        </>
      )}
    </CollectionReview>
  );
}
