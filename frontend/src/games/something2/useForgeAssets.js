// Data hooks for the Forge Assets tab over /api/admin/forge. Admin only.
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { authHeaders, apiFetch } from './src/js/net/auth.js';
import { API_URL } from '../../config.js';
import { pollEvery } from './forgeAssetsModel.js';

const BASE = `${API_URL}/api/admin/forge`;
const KEY = ['forge-assets'];

export async function call(path, method = 'GET', payload) {
  const res = await apiFetch(`${BASE}${path}`, {
    method, headers: authHeaders(), ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error || `Request failed (${res.status})`);
  return body;
}

export const useForgeStatus = () => useQuery({ queryKey: [...KEY, 'status'], queryFn: () => call('/status'), refetchInterval: 15000, retry: false });

export const useForgeConcepts = () => useQuery({ queryKey: [...KEY, 'concepts'], queryFn: () => call('/concepts'), retry: false });

export const useForgeConcept = (id) => useQuery({
  queryKey: [...KEY, 'concept', id], queryFn: () => call(`/concepts/${encodeURIComponent(id)}`), enabled: Boolean(id), retry: false,
});

export const useForgeJobs = () => useQuery({
  queryKey: [...KEY, 'jobs'], queryFn: () => call('/jobs'), refetchInterval: (q) => pollEvery(q.state.data?.jobs), retry: false,
});

function useForgeMutation(mutationFn, done) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: (data) => { if (done) toast.success(done(data)); },
    onError: (err) => toast.error(err.message, { duration: 8000 }),
    onSettled: () => qc.invalidateQueries({ queryKey: KEY }),
  });
}

export const useChooseConcept = () => useForgeMutation((concept) => call('/concept', 'PUT', { concept }), () => 'New art will use this concept');
export const useSaveConcept = () => useForgeMutation(
  ({ id, draft }) => (id ? call(`/concepts/${encodeURIComponent(id)}`, 'PATCH', draft) : call('/concepts', 'POST', draft)),
  () => 'Concept saved',
);
export const useSaveSoundStyle = () => useForgeMutation(
  ({ id, draft }) => call(`/concepts/${encodeURIComponent(id)}/sound`, 'PUT', draft), () => 'Sound style saved',
);
export const useTestPicture = () => useForgeMutation((payload) => call('/jobs/test', 'POST', payload));
export const useCancelJob = () => useForgeMutation((id) => call(`/jobs/${id}/cancel`, 'POST', {}));

export const useJobPicture = (id) => useForgePicture(id ? `/jobs/${id}/preview` : null);

// These routes need the login header, which an <img> can't send.
export function useForgePicture(path) {
  const [state, setState] = useState({ url: null, failed: false });
  useEffect(() => {
    if (!path) return undefined;
    let url = null;
    let gone = false;
    setState({ url: null, failed: false });
    (async () => {
      try {
        const res = await apiFetch(`${BASE}${path}`, { headers: authHeaders() });
        if (!res.ok) throw new Error('no picture');
        const blob = await res.blob();
        if (gone) return;
        url = URL.createObjectURL(blob);
        setState({ url, failed: false });
      } catch {
        if (!gone) setState({ url: null, failed: true });
      }
    })();
    return () => { gone = true; if (url) URL.revokeObjectURL(url); };
  }, [path]);
  return state;
}
