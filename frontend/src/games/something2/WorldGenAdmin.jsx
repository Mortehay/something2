import { useState } from 'react';
import styled from 'styled-components';
import { HiOutlineSparkles, HiOutlineExclamationTriangle } from 'react-icons/hi2';
import { useLocalPreview, useLocalSave } from './useWorldGen.js';
import { localRequestBody, reportVerdict, saveOutcome } from './worldGenLocal.js';
import { ACHIEVABLE, nearestAchievable, isMisleading } from './densityTargets.js';

const AdminContainer = styled.div`
  padding: 2rem; color: var(--s2-text); max-width: 1200px; margin: 0 auto;
  height: 100%; overflow-y: auto; background-color: var(--s2-surface);
`;
const Sub = styled.p`color: var(--s2-text-muted); margin: 0 0 1.5rem; font-size: 0.9rem;`;
const Button = styled.button`
  background: ${p => p.$bg || 'var(--s2-accent)'}; color: var(--s2-on-accent); border: none; border-radius: 6px;
  padding: 0.5rem 1rem; font-weight: bold; cursor: pointer; display: inline-flex; align-items: center; gap: 6px;
  &:disabled { opacity: 0.5; cursor: default; }
`;
const Card = styled.div`
  background: var(--s2-surface-raised); border: 1px solid ${p => (p.$selected ? 'var(--s2-accent)' : 'var(--s2-border)')};
  border-radius: 8px; padding: 1rem; margin-bottom: 1rem;
`;
const Row = styled.div`display: flex; gap: 0.75rem; align-items: center; flex-wrap: wrap; margin: 0.4rem 0;`;
const Input = styled.input`
  background: var(--s2-bg-sunken); color: var(--s2-text); border: 1px solid var(--s2-border-strong);
  border-radius: 4px; padding: 0.4rem;
`;
const Label = styled.span`color: var(--s2-text-muted); min-width: 130px;`;
const Stat = styled.span`color: var(--s2-text-secondary); font-size: 0.9rem;`;
const Badge = styled.span`
  background: ${p => p.$bg || 'var(--s2-border)'}; color: var(--s2-on-accent);
  border-radius: 999px; padding: 0.1rem 0.6rem; font-size: 0.75rem; font-weight: bold;
`;
const ErrorBanner = styled.div`
  background: var(--s2-bg-sunken); border: 1px solid var(--s2-danger, #b4423a); border-left-width: 4px;
  border-radius: 6px; padding: 0.9rem 1rem; margin-bottom: 1rem; color: var(--s2-text);
  display: flex; gap: 0.6rem; align-items: flex-start;
`;
const Mono = styled.pre`
  background: var(--s2-bg-sunken); border: 1px solid var(--s2-border); border-radius: 6px;
  padding: 0.6rem 0.8rem; overflow-x: auto; font-size: 0.8rem; color: var(--s2-text-secondary); margin: 0.5rem 0 0;
`;
// What the number in the box will ACTUALLY produce.
//
// `target_per_screen` looks like a dial and is a five-position switch: the
// generator picks a density tier, and the achievable per-screen values are
// 2.0 / 4.1 / 8.1 / 14.0 / 20.0. A request of 6 silently becomes 4.1. Offering
// a free number with no feedback is offering a continuous control over a
// discrete one, and the person reading "6" afterwards will reasonably believe
// they got about 6.
//
// So the achieved value is shown beside the requested one always, and the gap
// is called out when it exceeds the same 15% the generator itself warns at.
function AchievedNote({ requested }) {
  const hit = nearestAchievable(requested);
  if (!hit) return null;
  const off = isMisleading(requested);
  const pct = Math.round(hit.missesBy * 100);
  return (
    <Stat style={off ? { color: 'var(--s2-danger, #b4423a)' } : undefined}>
      → produces <strong>{hit.perScreen}</strong>/screen ({hit.tier})
      {off && ` — ${hit.shortfall < 0 ? 'short of' : 'over'} the ${hit.requested} you asked for by ${pct}%`}
    </Stat>
  );
}

// The values that cost nothing to ask for. Clicking one is the difference
// between a control that rounds silently and one that says what it can do.
function AchievablePicks({ onPick }) {
  return (
    <Row>
      <Label>Achievable</Label>
      {ACHIEVABLE.map(t => (
        <Button key={t.tier} $bg="var(--s2-border)" onClick={() => onPick(t.perScreen)}>
          {t.perScreen} <span style={{ opacity: 0.7 }}>({t.tier})</span>
        </Button>
      ))}
    </Row>
  );
}

const DEFAULT_FORM = {
  name: '', worlds: 6, target_per_screen: 6, size: 128, chunk_size: 32, biome_cell: 32,
};

function RegionFields({ form, set }) {
  return (
    <>
      <Row><Label>Name</Label><Input value={form.name} onChange={e => set('name', e.target.value)} placeholder="emerald-reach" /></Row>
      <Row>
        <Label>Worlds</Label><Input type="number" min="1" value={form.worlds} onChange={e => set('worlds', e.target.value)} />
        <Label>Creatures / screen</Label>
        <Input type="number" step="0.1" min="0" value={form.target_per_screen} onChange={e => set('target_per_screen', e.target.value)} />
        <AchievedNote requested={form.target_per_screen} />
      </Row>
      <AchievablePicks onPick={v => set('target_per_screen', v)} />
      <Row>
        <Label>Size (tiles)</Label><Input type="number" value={form.size} onChange={e => set('size', e.target.value)} />
        <Label>Chunk</Label><Input type="number" value={form.chunk_size} onChange={e => set('chunk_size', e.target.value)} />
        <Label>Biome cell</Label><Input type="number" value={form.biome_cell} onChange={e => set('biome_cell', e.target.value)} />
      </Row>
    </>
  );
}

// Pure: everything it shows comes in as props, so it renders under SSR tests.
export function LocalPreviewResult({
  preview, saving, confirmOverwrite, saved, saveError, onSave, onOverwrite, onCancelOverwrite,
}) {
  if (!preview) return null;
  const v = reportVerdict(preview.report);
  const failed = saveOutcome(saveError) === 'failed';
  const file = `${preview.name}.map.json`;
  return (
    <div>
      <Row>
        <strong>{preview.name}</strong>
        <Badge>{preview.author}</Badge>
        <Badge $bg={v.ok ? 'var(--s2-accent)' : 'var(--s2-danger, #b4423a)'}>
          {v.ok ? 'report ok' : `${v.problems.length} problem(s)`}
        </Badge>
        <Badge $bg={preview.valid ? 'var(--s2-accent)' : 'var(--s2-danger, #b4423a)'}>
          {preview.valid ? 'validates against this database' : `${preview.errors.length} validation error(s)`}
        </Badge>
      </Row>
      {v.totals && (
        <Row>
          <Stat>{v.totals.worlds} worlds</Stat>
          <Stat>· {v.totals.creatures} creatures</Stat>
          <Stat>· {v.totals.mean_per_screen} per screen (mean)</Stat>
          <Stat>· {preview.spec?.links?.length ?? 0} links</Stat>
        </Row>
      )}
      {preview.note && <Stat>{preview.note}</Stat>}
      {v.problems.length > 0 && (
        <ErrorBanner>
          <HiOutlineExclamationTriangle size={20} />
          <div>
            <strong>The generator reports {v.problems.length} problem(s) with this region.</strong>
            <Mono>{v.problems.map(p => (typeof p === 'string' ? p : JSON.stringify(p))).join('\n')}</Mono>
          </div>
        </ErrorBanner>
      )}
      {v.caveats.length > 0 && (
        <Mono>{'caveats from the generator (these do not fail the region):\n'
          + v.caveats.map(c => `  - ${typeof c === 'string' ? c : JSON.stringify(c)}`).join('\n')}</Mono>
      )}
      {!preview.valid && preview.errors.length > 0 && <Mono>{preview.errors.join('\n')}</Mono>}
      <Row>
        <Button disabled={!preview.valid || saving} onClick={onSave}>
          {saving ? 'Saving…' : 'Save as map spec'}
        </Button>
      </Row>
      {confirmOverwrite && (
        <Card>
          <Row><strong>Replace the existing map spec {file}?</strong></Row>
          <Row>
            <Button $bg="var(--s2-danger, #b4423a)" disabled={saving} onClick={onOverwrite}>Overwrite</Button>
            <Button $bg="var(--s2-border)" onClick={onCancelOverwrite}>Cancel</Button>
          </Row>
        </Card>
      )}
      {failed && (
        <ErrorBanner>
          <HiOutlineExclamationTriangle size={20} />
          <div>
            <strong>Not saved.</strong><div>{saveError.message}</div>
            {Array.isArray(saveError.errors) && saveError.errors.length > 0 && <Mono>{saveError.errors.join('\n')}</Mono>}
          </div>
        </ErrorBanner>
      )}
      {saved && (
        <Mono>{`Saved as seeds/maps/${saved.file}${saved.overwrote ? ' (replaced the existing file)' : ''}. `
          + 'In Seed / Export → Maps, run Export to list it, then Seed to build it on this PC. '
          + 'Commit seeds/ to share it. It does not become the entry world and is not linked to your '
          + 'other maps — link it in the World Map Editor.'}</Mono>
      )}
    </div>
  );
}

export default function WorldGenAdmin() {
  const [form, setForm] = useState(DEFAULT_FORM);
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const preview = useLocalPreview();
  const save = useLocalSave();
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));
  const generate = () => {
    save.reset();
    setConfirmOverwrite(false);
    preview.mutate(localRequestBody(form));
  };
  // Saves the params the PREVIEW was made from (server-normalised): the
  // backend regenerates from them, so what is written is what was shown.
  const doSave = (overwrite) => save.mutate(
    { name: preview.data.name, params: preview.data.params, overwrite },
    {
      onSuccess: () => setConfirmOverwrite(false),
      onError: (err) => setConfirmOverwrite(saveOutcome(err) === 'confirm_overwrite'),
    },
  );
  return (
    <AdminContainer>
      <h2 style={{ margin: '0 0 0.5rem' }}>Generated Worlds</h2>
      <Sub>
        Plans a region of connected maps by rules, on this PC. Layout is in tiles, positions in pixels at 100 px per tile.
      </Sub>
      <Card>
      <RegionFields form={form} set={set} />
      <Row>
        <Button disabled={!form.name.trim() || preview.isPending} onClick={generate}>
          <HiOutlineSparkles /> {preview.isPending ? 'Generating…' : 'Generate'}
        </Button>
        <Stat>Nothing is written until you save.</Stat>
      </Row>
      <LocalPreviewResult
        preview={preview.data}
        saving={save.isPending}
        confirmOverwrite={confirmOverwrite}
        saved={save.data || null}
        saveError={save.error || null}
        onSave={() => doSave(false)}
        onOverwrite={() => doSave(true)}
        onCancelOverwrite={() => { setConfirmOverwrite(false); save.reset(); }}
      />
      </Card>
    </AdminContainer>
  );
}
