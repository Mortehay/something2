// Sprites tab: turn creature and hero pictures into animated sprites, check them and put them
// in the game; and the pictures of spells, auras and other effects.
import { useState } from 'react';
import styled from 'styled-components';
import { Badge, Btn, Muted } from './seedUi.jsx';
import AdminLoading from './AdminLoading.jsx';
import ForgeStyleNote from './ForgeStyleNote.jsx';
import SpriteReview from './SpriteReview.jsx';
import EffectPictures from './EffectPictures.jsx';
import { assetUrl } from './useTileSprites.js';
import {
  KIND_FILTERS, PAGE_SIZE, STATE_FILTERS, creatureIds, filterSprites, isHero, progressText, rowId, stateLabel, stateTone, targetsOf,
} from './spritesModel.js';
import { useDetectBody, useForgeSprites, useQueueSprites, useSetBody } from './useForgeSprites.js';

const Page = styled.div`
  padding: 2rem; color: var(--s2-text); max-width: 1200px; margin: 0 auto;
  height: 100%; overflow-y: auto; background-color: var(--s2-surface); font-size: 1.4rem;
`;
const Row = styled.div`display: flex; gap: 0.6rem; flex-wrap: wrap; align-items: center; margin: 0.8rem 0;`;
const Card = styled.section`
  border: 1px solid var(--s2-border); border-radius: 8px; padding: 0.4rem 1.2rem; margin: 1rem 0; background: var(--s2-surface-raised);
`;
const Field = styled.label`
  display: inline-flex; gap: 0.4rem; align-items: center;
  select, input[type='search'] { font: inherit; padding: 0.4rem; border-radius: 6px; border: 1px solid var(--s2-border); background: var(--s2-bg-sunken); color: var(--s2-text); }
`;
const Table = styled.table`
  width: 100%; border-collapse: collapse;
  th, td { text-align: left; vertical-align: middle; padding: 0.5rem; border-top: 1px solid var(--s2-border); }
  th { color: var(--s2-text-muted); font-weight: 600; }
  img { width: 5.6rem; height: 5.6rem; object-fit: contain; background: var(--s2-bg-sunken); border-radius: 4px; }
`;
const Err = styled.p`margin: 0.4rem 0; color: var(--s2-danger);`;

const Options = ({ list }) => list.map((o) => <option key={o.id} value={o.id}>{o.label}</option>);

export function SpriteRows({ rows, selected, onToggle, onOpen }) {
  return (
    <Table>
      <thead><tr><th /><th>Picture</th><th>Name</th><th>Body</th><th>In the game</th><th>New sprite</th><th /></tr></thead>
      <tbody>
        {rows.map((s) => (
          <tr key={rowId(s)}>
            <td><input type="checkbox" aria-label={`Select ${s.name}`} checked={selected.has(rowId(s))} onChange={() => onToggle(rowId(s))} /></td>
            <td>{s.image ? <img src={assetUrl(s.image)} alt="" loading="lazy" /> : <Muted>None</Muted>}</td>
            <td>{s.name}{s.boss_tier && <> <Badge>{s.boss_tier}</Badge></>}</td>
            <td>{isHero(s) ? 'humanoid' : s.body_plan || <Muted>Not set</Muted>}</td>
            <td>{s.has_sheet ? 'Animated' : <Muted>Still picture</Muted>}</td>
            <td>
              <Badge $tone={stateTone(s.set?.status)}>{stateLabel(s.set?.status)}</Badge> {progressText(s.set)}
              {s.set?.error && <Err>{s.set.error}</Err>}
              {!s.has_source && <div><Muted>Needs a picture made with Forge Assets</Muted></div>}
            </td>
            <td>{s.set && <Btn onClick={() => onOpen(s.set.id)}>Look</Btn>}</td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

function Figures() {
  const { data, isLoading, error } = useForgeSprites();
  const [filter, setFilter] = useState({ search: '', kind: 'all', state: 'all' });
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState(() => new Set());
  const [actions, setActions] = useState(null);
  const [body, setBody] = useState('');
  const [open, setOpen] = useState(null);
  const queue = useQueueSprites();
  const saveBody = useSetBody();
  const detect = useDetectBody();
  if (isLoading) return <AdminLoading />;
  if (!data) return <Err role="alert">{error?.message}</Err>;

  const matching = filterSprites(data.subjects, filter);
  const pages = Math.max(1, Math.ceil(matching.length / PAGE_SIZE));
  const at = Math.min(page, pages - 1);
  const chosen = data.subjects.filter((s) => selected.has(rowId(s)));
  const animals = creatureIds(chosen);
  const wanted = actions || data.default_actions;
  const change = (key) => (e) => { setFilter({ ...filter, [key]: e.target.value }); setPage(0); };
  const toggle = (id) => setSelected((old) => {
    const next = new Set(old);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  const toggleAction = (a) => setActions(data.actions.filter((x) => (x === a ? !wanted.includes(a) : wanted.includes(x))));
  const start = () => {
    const pictures = chosen.length * wanted.length * 3;
    if (!window.confirm(`Start ${chosen.length} sprite(s)? After you approve the views, that is ${pictures} animations. It can take hours.`)) return;
    queue.mutate({ targets: targetsOf(chosen), actions: wanted }, { onSuccess: () => setSelected(new Set()) });
  };
  return (
    <>
      {error && <Err role="alert">{error.message}</Err>}
      <Row>
        <Field>Find <input type="search" value={filter.search} onChange={change('search')} /></Field>
        <Field>Show <select value={filter.kind} onChange={change('kind')}><Options list={KIND_FILTERS} /></select></Field>
        <Field>State <select value={filter.state} onChange={change('state')}><Options list={STATE_FILTERS} /></select></Field>
        <Btn disabled={!matching.length} onClick={() => setSelected(new Set(matching.map(rowId)))}>Select these {matching.length}</Btn>
        <Btn disabled={!selected.size} onClick={() => setSelected(new Set())}>Select none</Btn>
      </Row>
      <Card aria-label="Selected">
        <Row role="group" aria-label="Animations">
          <strong>{chosen.length} selected.</strong> Animations:
          {data.actions.map((a) => (
            <Field key={a}><input type="checkbox" checked={wanted.includes(a)} onChange={() => toggleAction(a)} />{a}</Field>
          ))}
          <Btn $primary disabled={!chosen.length || !wanted.length || queue.isPending} onClick={start}>Make sprites</Btn>
        </Row>
        <Row>
          <Field>Body <select value={body} onChange={(e) => setBody(e.target.value)}>
            <option value="">Not set</option>
            {data.bodies.map((b) => <option key={b} value={b}>{b}</option>)}
          </select></Field>
          <Btn disabled={!animals.length || saveBody.isPending} onClick={() => saveBody.mutate({ entity_ids: animals, body_plan: body || null })}>Set for the selected creatures</Btn>
          <Btn disabled={!animals.length || detect.isPending} onClick={() => detect.mutate({ ids: animals, size: data.detect_limit })}>
            {detect.isPending ? 'Reading the descriptions…' : 'Recognise from descriptions'}
          </Btn>
          <Muted>The body decides how a creature walks. Recognising never replaces a body set by a person.</Muted>
        </Row>
      </Card>
      {matching.length === 0 ? <Muted>Nobody matches.</Muted>
        : <SpriteRows rows={matching.slice(at * PAGE_SIZE, (at + 1) * PAGE_SIZE)} selected={selected} onToggle={toggle} onOpen={setOpen} />}
      {pages > 1 && (
        <Row>
          <Btn disabled={at === 0} onClick={() => setPage(at - 1)}>Previous</Btn>
          Page {at + 1} of {pages}
          <Btn disabled={at === pages - 1} onClick={() => setPage(at + 1)}>Next</Btn>
        </Row>
      )}
      {open && <SpriteReview id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

const TABS = [{ id: 'figures', label: 'Creatures and heroes' }, { id: 'effects', label: 'Effects' }];

export default function SpritesAdmin() {
  const [tab, setTab] = useState('figures');
  return (
    <Page>
      <h2>Sprites</h2>
      <ForgeStyleNote />
      <Row role="group" aria-label="Section">
        {TABS.map((t) => <Btn key={t.id} $primary={t.id === tab} aria-pressed={t.id === tab} onClick={() => setTab(t.id)}>{t.label}</Btn>)}
      </Row>
      {tab === 'figures' ? <Figures /> : <EffectPictures />}
    </Page>
  );
}
