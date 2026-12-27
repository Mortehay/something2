import { Link } from 'react-router-dom';
import { useForgeConcepts } from './useForgeAssets.js';

// Says who draws still pictures and in which style, next to every button that starts one.
export default function ForgeStyleNote() {
  const { data, isError } = useForgeConcepts();
  const title = data?.concepts.find((c) => c.id === data.chosen)?.title;
  return (
    <div style={{ fontSize: '1.1rem', opacity: 0.8, marginBottom: '0.75rem' }}>
      {isError ? 'Pictures are drawn by Forge Assets, which is not answering now. '
        : `Pictures are drawn by Forge Assets${title ? ` in the style “${title}”` : ''}. `}
      <Link to="/game/forge-assets" style={{ color: 'var(--s2-accent)' }}>{isError ? 'Check the connection' : 'Change the style'}</Link>
    </div>
  );
}
