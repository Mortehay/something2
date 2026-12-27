// Forge Assets admin tab: is the service there, which concept (rendering style) this game
// uses, and the jobs sent to it. The choice is this game's own: the service is shared.
import { useState } from 'react';
import styled from 'styled-components';
import { Badge, Muted, Btn, fmtTime } from './seedUi.jsx';
import AdminLoading from './AdminLoading.jsx';
import {
  useCancelJob, useChooseConcept, useForgeConcept, useForgeConcepts, useForgeJobs, useForgeStatus,
  useJobPicture, useSaveConcept, useSaveSoundStyle, useTestPicture,
} from './useForgeAssets.js';
import {
  CONCEPT_FIELDS, MAX_SOUND_STYLE, SOUND_FIELDS, canCancel, draftError, draftFrom, groupConcepts, jobLabel, jobTone, progressText, soundDraft, statusText,
} from './forgeAssetsModel.js';

const Page = styled.div`
  padding: 2rem; color: var(--s2-text); max-width: 1200px; margin: 0 auto;
  height: 100%; overflow-y: auto; background-color: var(--s2-surface); font-size: 1.4rem;
`;
const Card = styled.section`
  border: 1px solid var(--s2-border); border-radius: 8px; padding: 1rem 1.2rem; margin: 1rem 0;
  background: var(--s2-surface-raised); display: flex; flex-direction: column; gap: 0.8rem;
  h3 { margin: 0; font-size: 1.6rem; color: var(--s2-text-strong); }
`;
const Row = styled.div`display: flex; gap: 0.6rem; flex-wrap: wrap; align-items: center;`;
const Columns = styled.div`
  display: grid; grid-template-columns: 26rem 1fr; gap: 1.6rem; align-items: start;
  @media (max-width: 800px) { grid-template-columns: 1fr; }
`;
const List = styled.div`
  max-height: 46rem; overflow-y: auto; display: flex; flex-direction: column; gap: 0.2rem;
  h4 { margin: 0.6rem 0 0.2rem; font-size: 1.3rem; color: var(--s2-text-muted); }
`;
const Choice = styled.button`
  text-align: left; padding: 0.6rem 0.8rem; border-radius: 6px; cursor: pointer; font-size: 1.4rem;
  color: var(--s2-text); border: 1px solid ${(p) => (p.$on ? 'var(--s2-accent)' : 'transparent')};
  background: ${(p) => (p.$on ? 'var(--s2-bg-sunken)' : 'transparent')};
  display: flex; justify-content: space-between; gap: 0.6rem;
`;
const Texts = styled.dl`
  margin: 0; dt { font-weight: 600; color: var(--s2-text-strong); } dd { margin: 0 0 0.8rem; }
`;
const Form = styled.form`
  display: flex; flex-direction: column; gap: 0.8rem;
  label { display: flex; flex-direction: column; gap: 0.3rem; font-weight: 600; }
  input, textarea { font: inherit; font-weight: 400; padding: 0.6rem; border-radius: 6px; border: 1px solid var(--s2-border); background: var(--s2-bg-sunken); color: var(--s2-text); }
  textarea { min-height: 7rem; resize: vertical; }
`;
const PromptInput = styled.input`
  flex: 1; min-width: 22rem; font: inherit; padding: 0.6rem; border-radius: 6px;
  border: 1px solid var(--s2-border); background: var(--s2-bg-sunken); color: var(--s2-text);
`;
const Err = styled.p`margin: 0; color: var(--s2-danger);`;
const Warn = styled.p`margin: 0; padding: 0.6rem; border: 1px solid var(--s2-warning); color: var(--s2-warning); border-radius: 6px;`;
const Picture = styled.img`max-width: 32rem; width: 100%; border-radius: 6px; border: 1px solid var(--s2-border);`;
const Table = styled.table`
  width: 100%; border-collapse: collapse; font-size: 1.3rem;
  th, td { text-align: left; vertical-align: top; padding: 0.5rem; border-top: 1px solid var(--s2-border); }
  th { color: var(--s2-text-muted); font-weight: 600; }
`;

function ConceptForm({ id, initial, onClose }) {
  const [draft, setDraft] = useState(initial);
  const save = useSaveConcept();
  const problem = draftError(draft);
  const set = (key) => (e) => setDraft((d) => ({ ...d, [key]: e.target.value }));
  const submit = (e) => {
    e.preventDefault();
    if (!problem) save.mutate({ id, draft }, { onSuccess: onClose });
  };
  return (
    <Form onSubmit={submit}>
      <label>Title<input value={draft.title} onChange={set('title')} maxLength={80} /></label>
      {CONCEPT_FIELDS.map((f) => (
        <label key={f.key}>{f.label}<Muted>{f.help}</Muted>
          <textarea value={draft[f.key]} onChange={set(f.key)} maxLength={1000} />
        </label>
      ))}
      {problem && <Muted>{problem}</Muted>}
      <Row>
        <Btn type="submit" $primary disabled={Boolean(problem) || save.isPending}>{save.isPending ? 'Saving…' : 'Save concept'}</Btn>
        <Btn type="button" onClick={onClose}>Close without saving</Btn>
      </Row>
    </Form>
  );
}

function SoundStyle({ id, sound }) {
  const [draft, setDraft] = useState(null);
  const save = useSaveSoundStyle();
  if (!draft) {
    const filled = SOUND_FIELDS.filter((f) => sound?.[f.key]);
    return (
      <div>
        <Row><h3>Sound style</h3><Btn onClick={() => setDraft(soundDraft(sound))}>Edit sound style</Btn></Row>
        {filled.length === 0 && <Muted>None yet: sounds are made plain and realistic, without this concept&apos;s mood.</Muted>}
        <Texts>{filled.map((f) => <div key={f.key}><dt>{f.label}</dt><dd>{sound[f.key]}</dd></div>)}</Texts>
      </div>
    );
  }
  const submit = (e) => {
    e.preventDefault();
    save.mutate({ id, draft }, { onSuccess: () => setDraft(null) });
  };
  return (
    <Form onSubmit={submit}>
      <h3>Sound style</h3>
      {SOUND_FIELDS.map((f) => (
        <label key={f.key}>{f.label}<Muted>{f.help}</Muted>
          <input value={draft[f.key]} maxLength={MAX_SOUND_STYLE} onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })} />
        </label>
      ))}
      <Row>
        <Btn type="submit" $primary disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save sound style'}</Btn>
        <Btn type="button" onClick={() => setDraft(null)}>Close without saving</Btn>
      </Row>
    </Form>
  );
}

function ConceptDetail({ id, preset, chosen }) {
  const { data, isLoading, error } = useForgeConcept(id);
  const [form, setForm] = useState(null);
  const choose = useChooseConcept();
  if (isLoading) return <AdminLoading />;
  if (error) return <Err role="alert">{error.message}</Err>;
  if (form) return <ConceptForm {...form} onClose={() => setForm(null)} />;
  return (
    <div>
      <Row>
        <h3>{data.title}</h3>
        {chosen
          ? <Badge $tone="ok">Used by this game</Badge>
          : <Btn $primary disabled={choose.isPending} onClick={() => choose.mutate(id)}>Use this concept</Btn>}
        {!preset && <Btn onClick={() => setForm({ id, initial: draftFrom(data) })}>Edit</Btn>}
        <Btn onClick={() => setForm({ id: null, initial: draftFrom(data, { copy: true }) })}>Make a copy to edit</Btn>
      </Row>
      <Texts>
        {CONCEPT_FIELDS.filter((f) => data[f.key]).map((f) => (
          <div key={f.key}><dt>{f.label}</dt><dd>{data[f.key]}</dd></div>
        ))}
      </Texts>
      <SoundStyle id={id} sound={data.sound} />
    </div>
  );
}

function Concepts({ data, viewed, onView }) {
  const [creating, setCreating] = useState(false);
  const { own, presets } = groupConcepts(data.concepts);
  const shown = data.concepts.find((c) => c.id === viewed);
  const item = (c) => (
    <Choice key={c.id} type="button" $on={c.id === viewed} aria-pressed={c.id === viewed}
      onClick={() => { setCreating(false); onView(c.id); }}>
      {c.title}{c.id === data.chosen && <Badge $tone="ok">In use</Badge>}
    </Choice>
  );
  return (
    <Card aria-label="Concept">
      <Row><h3>Concept</h3><Btn onClick={() => setCreating(true)}>New concept</Btn></Row>
      <Muted>The style of everything made from now on. Art you already have does not change.</Muted>
      {!data.chosenExists && <Warn role="alert">The chosen concept ({data.chosen}) is gone from Forge Assets. Choose another one, or nothing can be made.</Warn>}
      <Columns>
        <List>
          {own.length > 0 && <><h4>Your concepts</h4>{own.map(item)}</>}
          <h4>Ready-made</h4>{presets.map(item)}
        </List>
        {creating && <ConceptForm id={null} initial={draftFrom(null)} onClose={() => setCreating(false)} />}
        {!creating && shown && <ConceptDetail key={shown.id} id={shown.id} preset={shown.preset} chosen={shown.id === data.chosen} />}
      </Columns>
    </Card>
  );
}

function JobPicture({ id }) {
  const { url, failed } = useJobPicture(id);
  if (failed) return <Err role="alert">The picture could not be loaded.</Err>;
  return url ? <Picture src={url} alt="Test picture" /> : <Muted>Loading the picture…</Muted>;
}

function Jobs({ viewed, viewedTitle }) {
  const { data, isLoading, error } = useForgeJobs();
  const [prompt, setPrompt] = useState('a wooden treasure chest with iron bands, closed');
  const [open, setOpen] = useState(null);
  const test = useTestPicture();
  const cancel = useCancelJob();
  const jobs = data?.jobs || [];
  const testing = jobs.some((j) => j.purpose === 'test' && jobTone(j.state) === 'info');
  return (
    <Card aria-label="Jobs">
      <h3>Try it</h3>
      <Row>
        <PromptInput aria-label="What to draw" value={prompt} maxLength={500} onChange={(e) => setPrompt(e.target.value)} />
        <Btn $primary disabled={testing || test.isPending || prompt.trim().length < 3 || !viewed}
          onClick={() => test.mutate({ prompt, concept: viewed }, { onSuccess: (job) => setOpen(job.id) })}>
          {testing ? 'Being made…' : 'Make a test picture'}
        </Btn>
      </Row>
      <Muted>Uses the concept you are looking at{viewedTitle ? `: ${viewedTitle}` : ''}. It does not change the game.</Muted>
      <h3>Recent jobs</h3>
      {isLoading && <AdminLoading />}
      {error && <Err role="alert">{error.message}</Err>}
      {!isLoading && !error && jobs.length === 0 && <Muted>Nothing has been made yet</Muted>}
      {jobs.length > 0 && (
        <Table>
          <thead><tr><th>Started</th><th>What</th><th>Concept</th><th>State</th><th /></tr></thead>
          <tbody>
            {jobs.map((j) => (
              <tr key={j.id}>
                <td>{fmtTime(j.created_at)}</td>
                <td>{j.prompt || j.name}{open === j.id && j.state === 'done' && <div><JobPicture id={j.id} /></div>}</td>
                <td>{j.concept}</td>
                <td><Badge $tone={jobTone(j.state)}>{jobLabel(j.state)}</Badge> {progressText(j)}{j.error && <Err>{j.error}</Err>}</td>
                <td>
                  {j.state === 'done' && <Btn onClick={() => setOpen(open === j.id ? null : j.id)}>{open === j.id ? 'Hide' : 'Show'}</Btn>}
                  {canCancel(j) && <Btn disabled={cancel.isPending} onClick={() => cancel.mutate(j.id)}>Cancel</Btn>}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </Card>
  );
}

export default function ForgeAssetsAdmin() {
  const status = useForgeStatus();
  const concepts = useForgeConcepts();
  const [picked, setPicked] = useState(null);
  const viewed = picked || (concepts.data?.chosenExists ? concepts.data.chosen : null);
  const viewedTitle = concepts.data?.concepts.find((c) => c.id === viewed)?.title;
  const connected = status.data?.connected;
  return (
    <Page>
      <h2>Forge Assets</h2>
      <Card aria-label="Connection">
        <Row>
          <h3>Connection</h3>
          {status.data && <Badge $tone={connected ? 'ok' : 'bad'}>{connected ? 'Connected' : 'Not connected'}</Badge>}
        </Row>
        {status.isLoading && <Muted>Checking…</Muted>}
        {status.error ? <Err role="alert">{status.error.message}</Err> : <span>{statusText(status.data)}</span>}
      </Card>
      {concepts.isLoading && <AdminLoading />}
      {concepts.error && connected && <Err role="alert">{concepts.error.message}</Err>}
      {concepts.data && <Concepts data={concepts.data} viewed={viewed} onView={setPicked} />}
      <Jobs viewed={viewed} viewedTitle={viewedTitle} />
    </Page>
  );
}
