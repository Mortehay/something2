// The window where a person looks at each picture of one sprite and decides about it.
import { useState } from 'react';
import styled from 'styled-components';
import { Badge, Btn, Modal, Muted } from './seedUi.jsx';
import AdminLoading from './AdminLoading.jsx';
import { MAX_WORDS, VIEWS, canRedo, canUse, isOpen, reviewParts, stateLabel, stateTone } from './spritesModel.js';
import {
  useCancelSprite, useForgeSprite, useRedoSprite, useReviewSprite, useSpriteInGame, useSpritePicture,
} from './useForgeSprites.js';

const Row = styled.div`display: flex; gap: 0.6rem; flex-wrap: wrap; align-items: center; margin: 0.8rem 0;`;
const Columns = styled.div`
  display: grid; grid-template-columns: repeat(3, 1fr); gap: 1.2rem; align-items: start;
  @media (max-width: 800px) { grid-template-columns: 1fr; }
  h4 { margin: 0 0 0.4rem; font-size: 1.4rem; }
`;
const Version = styled.div`
  border: 1px solid ${(p) => (p.$approved ? 'var(--s2-success)' : 'var(--s2-border)')}; border-radius: 6px;
  padding: 0.6rem; margin-bottom: 0.8rem; opacity: ${(p) => (p.$rejected ? 0.55 : 1)};
  img { width: 100%; max-height: 26rem; object-fit: contain; background: var(--s2-bg-sunken); border-radius: 4px; }
`;
const Words = styled.input`
  width: 100%; font: inherit; padding: 0.5rem; margin-bottom: 0.4rem; border-radius: 6px;
  border: 1px solid var(--s2-border); background: var(--s2-bg-sunken); color: var(--s2-text);
`;
const Err = styled.p`margin: 0.4rem 0; color: var(--s2-danger);`;

const DECISIONS = { approved: ['Approved', 'ok'], rejected: ['Rejected', 'bad'] };

export function VersionCard({ spriteId, name, part, view, cell, busy, onReview }) {
  const at = { action: part.id, direction: view.id, version: cell.version };
  const { url, failed } = useSpritePicture(spriteId, at);
  const [label, tone] = DECISIONS[cell.status] || ['Not decided', undefined];
  const decide = (status) => onReview({ ...at, status });
  return (
    <Version $approved={cell.status === 'approved'} $rejected={cell.status === 'rejected'}>
      {url && <img src={url} alt={`${name}, ${part.label}, ${view.label}, ${cell.version}`} />}
      {!url && (failed ? <Err role="alert">The picture could not be loaded.</Err> : <Muted>Loading the picture…</Muted>)}
      <Row>
        <Muted>{cell.version}</Muted><Badge $tone={tone}>{label}</Badge>
        {cell.view_changed && <Badge $tone="warn">Made from an older view</Badge>}
      </Row>
      {cell.note && <Muted>{cell.note}</Muted>}
      <Row>
        <Btn $primary disabled={busy || !url || cell.status === 'approved'} onClick={() => decide('approved')}>Approve</Btn>
        <Btn disabled={busy || !url || cell.status === 'rejected'} onClick={() => decide('rejected')}>Reject</Btn>
      </Row>
    </Version>
  );
}

function Redo({ part, view, busy, onRedo }) {
  const [words, setWords] = useState('');
  return (
    <div>
      <Words aria-label={`What to change: ${part.label}, ${view.label}`} placeholder="What to change (optional)" value={words}
        maxLength={MAX_WORDS} onChange={(e) => setWords(e.target.value)} />
      <Btn disabled={busy} onClick={() => onRedo({ action: part.id, direction: view.id, detail: words })}>Make another version</Btn>
    </div>
  );
}

export default function SpriteReview({ id, onClose }) {
  const { data, isLoading, error } = useForgeSprite(id);
  const [open, setOpen] = useState(undefined);
  const review = useReviewSprite(id);
  const redo = useRedoSprite(id);
  const use = useSpriteInGame(id);
  const cancel = useCancelSprite(id);
  const busy = review.isPending || redo.isPending || use.isPending || cancel.isPending;
  const parts = data ? reviewParts(data) : [];
  const startAt = data && ['review_views', 'views', 'waiting'].includes(data.status) ? null : parts[1]?.id ?? null;
  const part = parts.find((p) => p.id === (open === undefined ? startAt : open)) || parts[0];
  return (
    <Modal onClose={onClose} $w="1100px" label="Check the sprite">
      {isLoading && <AdminLoading />}
      {error && <Err role="alert">{error.message}</Err>}
      {data && (
        <>
          <Row>
            <h3 style={{ margin: 0 }}>{data.name}</h3>
            <Badge $tone={stateTone(data.status)}>{stateLabel(data.status)}</Badge>
            <Btn $primary disabled={busy || !canUse(data)} title={canUse(data) ? undefined : 'Approve one version of every animation and direction first'}
              onClick={() => use.mutate()}>{use.isPending ? 'Putting it in the game…' : 'Use in game'}</Btn>
            {isOpen(data.status) && <Btn disabled={busy} onClick={() => cancel.mutate()}>Cancel this sprite</Btn>}
            <Btn onClick={onClose}>Close</Btn>
          </Row>
          {data.error && <Err role="alert">{data.error}</Err>}
          <Row role="group" aria-label="What to look at">
            {parts.map((p) => (
              <Btn key={p.label} $primary={p === part} aria-pressed={p === part} onClick={() => setOpen(p.id)}>
                {p.label} {p.approved}/{VIEWS.length}
              </Btn>
            ))}
          </Row>
          {data.status === 'review_views' && <Muted>Approve one front, one side and one back view. The animations start after the third.</Muted>}
          <Columns>
            {VIEWS.map((view) => {
              const cells = part.cells[view.id] || [];
              return (
                <section key={view.id} aria-label={view.label}>
                  <h4>{view.label}</h4>
                  {cells.length === 0 && <Muted>Nothing yet</Muted>}
                  {[...cells].reverse().map((cell) => (
                    <VersionCard key={`${part.id}-${cell.version}`} spriteId={id} name={data.name} part={part} view={view} cell={cell} busy={busy} onReview={review.mutate} />
                  ))}
                  {canRedo(data, part.id) && <Redo key={`${part.id}-${view.id}`} part={part} view={view} busy={busy} onRedo={redo.mutate} />}
                </section>
              );
            })}
          </Columns>
        </>
      )}
    </Modal>
  );
}
