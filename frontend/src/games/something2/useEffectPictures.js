// Data hooks for effect pictures and their prompts over /api/sprite-admin. Admin only.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { API_URL } from '../../config.js';
import { apiFetch, authHeaders } from './src/js/net/auth.js';
import { effectsWorking } from './effectSprites.js';
import { BUFF_VISUALS_QUERY_KEY } from './useBuffVisuals.js';
import { STATUS_VISUALS_QUERY_KEY } from './useMaps.js';

const KEY = ['effect-pictures'];

async function request(path, method = 'GET', payload) {
  const res = await apiFetch(`${API_URL}/api/sprite-admin${path}`, {
    method, headers: authHeaders(), ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error || `Request failed (${res.status})`);
  return body;
}

export const useEffectPictures = () => useQuery({
  queryKey: KEY, queryFn: () => request('/effects'), refetchInterval: (q) => (effectsWorking(q.state.data?.subjects) ? 5000 : false),
});

function useEffectMutation(mutationFn, done, alsoRefresh = [], quiet = false) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: (data) => { toast.success(typeof done === 'function' ? done(data) : done); },
    onError: (err) => { if (!quiet) toast.error(err.message, { duration: 8000 }); },
    onSettled: () => { for (const queryKey of [KEY, ...alsoRefresh]) qc.invalidateQueries({ queryKey }); },
  });
}

export const useQueueEffects = () => useEffectMutation(
  (body) => request('/effects/jobs', 'POST', body),
  (d) => `${d.queued.length} queued${d.skipped.length ? `, ${d.skipped.length} already in the queue` : ''}`,
);
// The Buff Auras screen and a running game read these two lists.
export const useApproveEffect = () => useEffectMutation(
  (id) => request(`/effects/jobs/${id}/approve`, 'POST', {}), 'Now used in the game', [BUFF_VISUALS_QUERY_KEY, STATUS_VISUALS_QUERY_KEY],
);
export const useResumeEffects = () => useEffectMutation(() => request('/effects/dispatch', 'POST', {}), 'Drawing again');

const promptPath = (s) => `/prompts/${s.subject_kind}/${encodeURIComponent(s.name)}`;
export const useRegeneratePrompt = () => useEffectMutation((s) => request(`${promptPath(s)}/regenerate`, 'POST', {}), 'New prompt written');
// The editor shows a refused save itself.
export const useSavePrompt = () => useEffectMutation(({ subject, text }) => request(promptPath(subject), 'PUT', { text }), 'Prompt saved', [], true);
export const useRevertPrompt = () => useEffectMutation((s) => request(promptPath(s), 'DELETE'), 'Back to the standard prompt');
