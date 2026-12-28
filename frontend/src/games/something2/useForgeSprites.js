// Data hooks for the Sprites tab over /api/admin/forge/sprites. Admin only.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { call, useForgePicture } from './useForgeAssets.js';
import { chunk, isMoving, pollEvery, queuedText } from './spritesModel.js';

const KEY = ['forge-sprites'];
const PATH = '/sprites';

export const useForgeSprites = () => useQuery({
  queryKey: [...KEY, 'list'], queryFn: () => call(PATH), refetchInterval: (q) => pollEvery(q.state.data?.subjects), retry: false,
});

export const useForgeSprite = (id) => useQuery({
  queryKey: [...KEY, 'one', id], queryFn: () => call(`${PATH}/${id}`), retry: false,
  refetchInterval: (q) => (isMoving(q.state.data?.status) ? 10000 : false),
});

function useSpriteMutation(mutationFn, done, alsoRefresh = []) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: (data) => { if (done) toast.success(done(data), { duration: 6000 }); },
    onError: (err) => toast.error(err.message, { duration: 8000 }),
    onSettled: () => { for (const queryKey of [KEY, ...alsoRefresh]) qc.invalidateQueries({ queryKey }); },
  });
}

export const useQueueSprites = () => useSpriteMutation((body) => call(PATH, 'POST', body), queuedText);
export const useSetBody = () => useSpriteMutation((body) => call(`${PATH}/body`, 'POST', body), (d) => `Body set for ${d.updated}`);

// One request per group, so a failure keeps what was already saved.
export const useDetectBody = () => useSpriteMutation(async ({ ids, size }) => {
  let detected = 0;
  let undecided = 0;
  for (const entity_ids of chunk(ids, size)) {
    const r = await call(`${PATH}/body/detect`, 'POST', { entity_ids });
    detected += Object.keys(r.detected).length;
    undecided += r.undecided.length;
  }
  return { detected, undecided };
}, (d) => `${d.detected} recognised${d.undecided ? `, ${d.undecided} left as they were` : ''}`);

export const useReviewSprite = (id) => useSpriteMutation((body) => call(`${PATH}/${id}/review`, 'POST', body));
export const useRedoSprite = (id) => useSpriteMutation((body) => call(`${PATH}/${id}/redo`, 'POST', body), () => 'Another version is being made');
export const useCancelSprite = (id) => useSpriteMutation(() => call(`${PATH}/${id}/cancel`, 'POST', {}), () => 'Cancelled');
export const useSpriteInGame = (id) => useSpriteMutation(
  () => call(`${PATH}/${id}/use`, 'POST', {}), () => 'The game now uses these animations', [['entityTypes'], ['mapConfig']],
);

export function useSpritePicture(id, { action, direction, version }) {
  const query = new URLSearchParams({ direction, version, ...(action && { action }) });
  return useForgePicture(`${PATH}/${id}/picture?${query}`);
}
