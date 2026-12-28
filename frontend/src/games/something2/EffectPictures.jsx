// The Effects part of the Sprites tab: one still picture per spell, aura, buff and beam. The
// game moves and turns it.
import { useState } from 'react';
import styled from 'styled-components';
import { Badge, Btn, Muted } from './seedUi.jsx';
import AdminLoading from './AdminLoading.jsx';
import SpritePromptCell from './SpritePromptCell.jsx';
import { EffectStripPreview, effectThumbStyle } from './EffectStripPreview.jsx';
import { EFFECT_FILTERS, effectKey, effectRowStatusLabel, effectsWorking, filterEffects, previewSprite } from './effectSprites.js';
import {
  useApproveEffect, useEffectPictures, useQueueEffects, useRegeneratePrompt, useResumeEffects, useRevertPrompt, useSavePrompt,
} from './useEffectPictures.js';

const Row = styled.div`display: flex; gap: 0.6rem; flex-wrap: wrap; align-items: center; margin: 0.8rem 0;`;
const Field = styled.label`
  display: inline-flex; gap: 0.4rem; align-items: center;
  select, input[type='search'] { font: inherit; padding: 0.4rem; border-radius: 6px; border: 1px solid var(--s2-border); background: var(--s2-bg-sunken); color: var(--s2-text); }
`;
const Table = styled.table`
  width: 100%; border-collapse: collapse;
  th, td { text-align: left; vertical-align: top; padding: 0.5rem; border-top: 1px solid var(--s2-border); }
  th { color: var(--s2-text-muted); font-weight: 600; }
`;
const Thumb = styled.button`width: 5.6rem; height: 5.6rem; border: 1px solid var(--s2-border); border-radius: 4px; cursor: pointer; background-repeat: no-repeat;`;
const Err = styled.p`margin: 0.4rem 0; color: var(--s2-danger);`;

const toneOf = (label) => {
  if (label === 'approved') return 'ok';
  if (label === 'ready to approve') return 'warn';
  if (label.startsWith('failed')) return 'bad';
  return label === 'none' ? undefined : 'info';
};
const target = (s) => ({ subject_kind: s.subject_kind, name: s.name });

export function EffectRows({ rows, selected, onToggle, onOpen, promptProps }) {
  return (
    <Table>
      <thead><tr><th /><th>Picture</th><th>Name</th><th>State</th><th>Prompt</th></tr></thead>
      <tbody>
        {rows.map((s) => {
          const shown = previewSprite(s);
          const label = effectRowStatusLabel(s);
          return (
            <tr key={effectKey(s)}>
              <td><input type="checkbox" aria-label={`Select ${s.name}`} disabled={s.missing} checked={selected.has(effectKey(s))} onChange={() => onToggle(effectKey(s))} /></td>
              <td>{shown ? <Thumb type="button" aria-label={`Look at ${s.name}`} style={effectThumbStyle(shown, s.blend)} onClick={() => onOpen(effectKey(s))} /> : <Muted>None</Muted>}</td>
              <td>{s.name.replace(/_/g, ' ')}<div><Muted>{s.group}{s.retired ? ', not used any more' : ''}</Muted></div></td>
              <td><Badge $tone={toneOf(label)}>{label}</Badge>{s.missing && <Err>This effect was renamed or deleted.</Err>}</td>
              <td><SpritePromptCell subject={s} {...promptProps(s)} /></td>
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}

export default function EffectPictures() {
  const { data, isLoading, error } = useEffectPictures();
  const [filter, setFilter] = useState({ search: '', state: 'all' });
  const [selected, setSelected] = useState(() => new Set());
  const [rewrite, setRewrite] = useState(false);
  const [open, setOpen] = useState(null);
  const queue = useQueueEffects();
  const approve = useApproveEffect();
  const resume = useResumeEffects();
  const regenerate = useRegeneratePrompt();
  const save = useSavePrompt();
  const revert = useRevertPrompt();
  if (isLoading) return <AdminLoading />;
  if (!data) return <Err role="alert">{error?.message}</Err>;

  const rows = filterEffects(data.subjects, filter);
  const chosen = data.subjects.filter((s) => selected.has(effectKey(s)));
  const shown = data.subjects.find((s) => effectKey(s) === open);
  const toggle = (key) => setSelected((old) => {
    const next = new Set(old);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  const promptProps = (s) => ({
    pending: [regenerate, revert].some((m) => m.isPending && effectKey(m.variables) === effectKey(s)),
    onRegenerate: () => regenerate.mutate(s),
    onSave: (text) => save.mutateAsync({ subject: s, text }),
    onRevert: () => revert.mutate(s),
  });
  return (
    <>
      {error && <Err role="alert">{error.message}</Err>}
      <Row>
        <Field>Find <input type="search" value={filter.search} onChange={(e) => setFilter({ ...filter, search: e.target.value })} /></Field>
        <Field>State <select value={filter.state} onChange={(e) => setFilter({ ...filter, state: e.target.value })}>
          {EFFECT_FILTERS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
        </select></Field>
        <Btn disabled={!rows.length} onClick={() => setSelected(new Set(rows.filter((s) => !s.missing).map(effectKey)))}>Select these {rows.length}</Btn>
        <Btn disabled={!selected.size} onClick={() => setSelected(new Set())}>Select none</Btn>
      </Row>
      <Row>
        <strong>{chosen.length} selected.</strong>
        <Field><input type="checkbox" checked={rewrite} onChange={(e) => setRewrite(e.target.checked)} />Write new prompts first</Field>
        <Btn $primary disabled={!chosen.length || queue.isPending}
          onClick={() => queue.mutate({ targets: chosen.map(target), regenerate: rewrite }, { onSuccess: () => setSelected(new Set()) })}>Draw pictures</Btn>
        {effectsWorking(data.subjects) && !data.dispatcher.running && (
          <Btn disabled={resume.isPending} onClick={() => resume.mutate()}>Continue the queue</Btn>
        )}
      </Row>
      {rows.length === 0 ? <Muted>Nothing matches.</Muted>
        : <EffectRows rows={rows} selected={selected} onToggle={toggle} onOpen={setOpen} promptProps={promptProps} />}
      {shown && (
        <EffectStripPreview subject={shown} pending={queue.isPending || approve.isPending} onClose={() => setOpen(null)}
          onRedraw={() => queue.mutate({ targets: [target(shown)] })}
          onApprove={shown.job ? () => approve.mutate(shown.job.id) : null} />
      )}
    </>
  );
}
