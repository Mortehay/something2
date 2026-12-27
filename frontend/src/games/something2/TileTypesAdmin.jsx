import { useState, useEffect } from 'react';
import styled from 'styled-components';
import { useTileTypes, useCreateTileType, useUpdateTileType, useDeleteTileType, useEntityTypes } from './useMaps.js';
import { HiOutlineTrash, HiOutlinePencil, HiOutlinePlus, HiOutlineXMark } from "react-icons/hi2";
import toast from 'react-hot-toast';
import { useGenerateTileJob, useTileJob, useApproveTileImage, useApproveTileSprite, assetUrl } from './useTileSprites.js';
import { useSpriteCapability } from './useSprites.js';
import { useBiomes } from './useBiomes.js';
import { ProviderPinField, pinToSelectValue, selectValueToPin } from './ProviderPinField.jsx';
import { validateTileType } from './catalogValidation.js';
import { entityTypesReferencingTile } from './catalogReferences.js';
import { withOptionalBiome, withOptionalProvider } from './generationJobPayload.js';
import ForgeStyleNote from './ForgeStyleNote.jsx';
import { ProviderChoice, ProviderAnimationNote } from './ProviderChoice.jsx';
import BulkRegenerateButton from './BulkRegenerateButton.jsx';
import AdminLoading from './AdminLoading.jsx';

const AdminContainer = styled.div`
  padding: 2rem;
  color: var(--s2-text);
  max-width: 1200px;
  margin: 0 auto;
  height: 100%;
  overflow-y: auto;
  background-color: var(--s2-surface);
`;

const Header = styled.div`
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 2rem;

  h2 {
    font-size: 2.4rem;
    color: var(--s2-accent);
  }
`;

const HeaderActions = styled.div`
  display: flex; align-items: center; gap: 1rem; flex-wrap: wrap;
`;

const TileGrid = styled.div`
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: 2rem;
`;

const TileCard = styled.div`
  background: var(--s2-overlay);
  border: 1px solid color-mix(in srgb, var(--s2-accent) 20%, transparent);
  border-radius: 12px;
  padding: 1.5rem;
  transition: all 0.3s ease;

  &:hover {
    border-color: var(--s2-accent);
    transform: translateY(-2px);
    box-shadow: 0 4px 20px var(--s2-accent-tint);
  }
`;

const TileHeader = styled.div`
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  margin-bottom: 1.5rem;
`;

const TileInfo = styled.div`
  display: flex;
  align-items: center;
  gap: 1rem;
`;

const ColorBadge = styled.div`
  width: 40px;
  height: 40px;
  border-radius: 8px;
  background-color: ${props => props.color};
  border: 2px solid var(--s2-hairline);
`;

const TextureBadge = styled.img`
  width: 40px;
  height: 40px;
  border-radius: 8px;
  object-fit: cover;
  image-rendering: pixelated;
  border: 2px solid var(--s2-hairline);
`;

// URL of a tile's rendered texture (static image or animation atlas), or null
// when the tile is plain color. SOMET-235: asset keys are now job-id-scoped
// and never reused across regenerations, so a fresh approval is already a
// fresh key/URL; the `?v=updated_at` cache-buster is now redundant-but-harmless
// insurance rather than the thing making the swap visible.
function tileTextureUrl(tile) {
  const key = tile.render_mode === 'animated'
    ? tile.sprite?.atlas_key
    : tile.render_mode === 'image'
      ? tile.image
      : null;
  return key ? `${assetUrl(key)}?v=${encodeURIComponent(tile.updated_at || '')}` : null;
}

const TileName = styled.h3`
  font-size: 1.8rem;
  margin: 0;
  text-transform: capitalize;
`;

const ActionButtons = styled.div`
  display: flex;
  gap: 0.5rem;
`;

const IconButton = styled.button`
  background: none;
  border: none;
  color: var(--s2-text-muted);
  cursor: pointer;
  padding: 0.5rem;
  font-size: 1.8rem;
  border-radius: 4px;
  transition: all 0.2s;

  &:hover {
    color: ${props => props.$delete ? 'var(--s2-danger)' : 'var(--s2-accent)'};
    background: var(--s2-overlay);
  }
`;

const TileStats = styled.div`
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 1rem;
  font-size: 1.2rem;
  opacity: var(--s2-stat-dim);
  margin-bottom: 1rem;
`;

const StatItem = styled.div`
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  
  span:first-child {
    font-weight: bold;
    color: var(--s2-accent);
    font-size: 1rem;
    text-transform: uppercase;
  }
`;

const NeighborsList = styled.div`
  margin-top: 1rem;
  padding-top: 1rem;
  border-top: 1px solid var(--s2-hairline);

  span:first-child {
    display: block;
    font-weight: bold;
    color: var(--s2-accent);
    font-size: 1rem;
    text-transform: uppercase;
    margin-bottom: 0.5rem;
  }
`;

const TagCloud = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
`;

const Tag = styled.span`
  background: var(--s2-accent-tint);
  border: 1px solid var(--s2-accent-tint-strong);
  padding: 0.2rem 0.6rem;
  border-radius: 4px;
  font-size: 1rem;
`;

/* Form Styles */
const Overlay = styled.div`
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: var(--s2-scrim);
  backdrop-filter: blur(5px);
  display: flex;
  justify-content: center;
  align-items: center;
  z-index: 2000;
`;

const Modal = styled.div`
  background: var(--s2-surface);
  border: 2px solid var(--s2-accent);
  border-radius: 16px;
  width: 90%;
  max-width: 500px;
  max-height: 90vh;
  overflow-y: auto;
  padding: 2.5rem;
  box-shadow: 0 0 40px var(--s2-scrim-soft);
`;

const Form = styled.form`
  display: flex;
  flex-direction: column;
  gap: 1.5rem;
`;

const FormGroup = styled.div`
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  
  label {
    font-size: 1.2rem;
    color: var(--s2-accent);
    font-weight: bold;
  }

  input, select, textarea {
    background: var(--s2-bg);
    border: 1px solid var(--s2-border-strong);
    color: var(--s2-text-strong);
    padding: 1rem;
    border-radius: 8px;
    font-size: 1.4rem;
    font-family: inherit;

    &:focus {
      outline: none;
      border-color: var(--s2-accent);
    }
  }
`;

const CheckboxGroup = styled.div`
  display: flex;
  align-items: center;
  gap: 1rem;
  
  input {
    width: 20px;
    height: 20px;
  }
`;

const MultiSelect = styled.div`
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 0.5rem;
  max-height: 150px;
  overflow-y: auto;
  padding: 1rem;
  background: var(--s2-bg);
  border-radius: 8px;
  border: 1px solid var(--s2-border-strong);
`;

const FormActions = styled.div`
  display: flex;
  justify-content: flex-end;
  gap: 1rem;
  margin-top: 1rem;
`;

const MainButton = styled.button`
  background: var(--s2-btn-primary);
  color: var(--s2-on-accent);
  border: none;
  padding: 1rem 2rem;
  border-radius: 8px;
  font-size: 1.4rem;
  cursor: pointer;
  transition: all 0.2s;

  &:hover { background: var(--s2-accent); }
  &:disabled { background: var(--s2-disabled-bg); color: var(--s2-text-dim); cursor: not-allowed; }
`;

const SecondaryButton = styled.button`
  background: transparent;
  color: var(--s2-text-strong);
  border: 1px solid var(--s2-hairline-strong);
  padding: 1rem 2rem;
  border-radius: 8px;
  font-size: 1.4rem;
  cursor: pointer;

  &:hover { background: var(--s2-overlay); }
`;

function TileSpritePanel({ tile, biome, onBiomeChange }) {
  const [mode, setMode] = useState(null);     // 'image' | 'animated' while a job runs
  const [jobId, setJobId] = useState(null);
  // '' = follow the active provider; 'local' = pin to sprite-gen; '<id>' = pin
  // to that provider. See generationJobPayload.withOptionalProvider.
  //
  // Seeded from the tile's SAVED pin rather than always ''. This selector is a
  // one-job override and Save Changes does not write it -- but two dropdowns a
  // few rows apart, one of which persists and one of which silently does not,
  // reads as a bug every time. Starting it on whatever the tile is actually
  // pinned to makes the two agree on open, so changing it is visibly a
  // deviation from the saved choice instead of a setting that "didn't save".
  const [provider, setProvider] = useState(
    () => pinToSelectValue(tile.ai_provider_mode, tile.ai_provider_id),
  );
  const { data: capability } = useSpriteCapability();
  const { biomes, isLoadingBiomes } = useBiomes();
  const generate = useGenerateTileJob();
  const { data: job } = useTileJob(jobId);
  const approveImage = useApproveTileImage();
  const approveSprite = useApproveTileSprite();

  const start = (which) => {
    setMode(which);
    setJobId(null);
    generate.mutate(
      withOptionalProvider(
        withOptionalBiome(
          { tile_type: tile.name, base_prompt: tile.prompt || tile.name, frames: which === 'animated' ? 4 : 1 },
          biome,
        ),
        which === 'animated' ? provider : '',
      ),
      { onSuccess: (data) => setJobId(data.job_id) }
    );
  };

  const status = job?.status;
  const result = job?.result;
  const previewKey = mode === 'animated' ? result?.atlas_key : result?.image_key;
  // SOMET-235: asset keys are now job-id-scoped (e.g. sprites/tiles/grass/<job_id>/static.png),
  // so previewKey is already unique per generation and the browser can't be
  // serving a stale cached texture under it. The `?v=` here is now
  // redundant-but-harmless insurance, not what makes a fresh texture show.
  const previewUrl = previewKey ? `${assetUrl(previewKey)}?v=${jobId}` : null;

  // The tile's currently-saved texture (persisted via a previous Approve), shown
  // whenever render mode isn't plain color — independent of any live job.
  const savedUrl = tileTextureUrl(tile);

  const approve = () => {
    if (!result) return;
    if (mode === 'animated') {
      approveSprite.mutate({ tileId: tile.id, atlas_key: result.atlas_key, manifest_key: result.manifest_key, frames: result.frames, job_id: jobId });
    } else {
      approveImage.mutate({ tileId: tile.id, image_key: result.image_key, job_id: jobId });
    }
  };

  return (
    <FormGroup>
      <label>AI Texture / Animation</label>
      <div style={{ fontSize: '1rem', opacity: 0.7, marginBottom: '0.5rem' }}>
        {capability ? `Backend tier: ${capability.tier} (${capability.recommended_backend})` : 'Sprite service…'}
        {' · '}render mode: {tile.render_mode || 'color'}
      </div>
      <div style={{ marginBottom: '0.75rem' }}>
        <label style={{ display: 'block', fontSize: '1.1rem', color: 'var(--s2-accent)', marginBottom: '0.25rem' }}>
          Biome art context (optional)
        </label>
        <select
          value={biome}
          onChange={(e) => onBiomeChange(e.target.value)}
          disabled={isLoadingBiomes}
          style={{ background: 'var(--s2-bg)', border: '1px solid var(--s2-accent-tint-strong)', color: 'var(--s2-text-strong)', padding: '0.6rem', borderRadius: 8, fontSize: '1.2rem' }}
        >
          <option value="">— none —</option>
          {biomes.map((b) => <option key={b.id} value={b.name}>{b.name}</option>)}
        </select>
        <div style={{ fontSize: '1rem', opacity: 0.6, marginTop: '0.25rem' }}>
          Adds that biome's colours and leaves out what does not belong there.
        </div>
      </div>
      <ForgeStyleNote />
      <ProviderChoice value={provider} onChange={setProvider} />
      <ProviderAnimationNote provider={provider} />
      <div style={{ display: 'flex', gap: '0.5rem' }}>
        <SecondaryButton type="button" onClick={() => start('image')} disabled={generate.isPending}>Generate texture</SecondaryButton>
        <SecondaryButton type="button" onClick={() => start('animated')} disabled={generate.isPending}>Generate animation</SecondaryButton>
      </div>
      {savedUrl && status !== 'done' && (
        <div style={{ marginTop: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
          <img src={savedUrl} alt="current texture" style={{ width: 64, height: 64, imageRendering: 'pixelated', background: 'var(--s2-bg)', borderRadius: 6 }} />
          <span style={{ fontSize: '1rem', opacity: 0.7 }}>Current {tile.render_mode} texture</span>
        </div>
      )}
      {jobId && (
        <div style={{ marginTop: '0.75rem', fontSize: '1.1rem' }}>
          {status && status !== 'done' && status !== 'error' && <span>Generating… ({job?.progress?.done ?? 0}/{job?.progress?.total ?? 0})</span>}
          {status === 'error' && <span style={{ color: 'var(--s2-danger)' }}>Generation failed: {job?.error}</span>}
          {status === 'done' && result?.warning && <div style={{ color: 'var(--s2-warning)' }}>Check before approving: {result.warning}</div>}
          {status === 'done' && result && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', marginTop: '0.5rem' }}>
              {previewUrl && <img src={previewUrl} alt="preview" style={{ width: 64, height: 64, imageRendering: 'pixelated', background: 'var(--s2-bg)', borderRadius: 6 }} />}
              <MainButton type="button" onClick={approve} disabled={approveImage.isPending || approveSprite.isPending}>
                Approve {mode === 'animated' ? 'animation' : 'texture'}
              </MainButton>
            </div>
          )}
        </div>
      )}
    </FormGroup>
  );
}

function TileTypesAdmin() {
  const { tileTypes, isLoadingTileTypes } = useTileTypes();
  // F-027/SOMET-207: only needed to warn before a delete orphans a reference
  // -- see handleDelete below.
  const { entityTypes } = useEntityTypes();
  const createMutation = useCreateTileType();
  const updateMutation = useUpdateTileType();
  const deleteMutation = useDeleteTileType();

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingTile, setEditingTile] = useState(null);
  
  const [formData, setFormData] = useState({
    name: '',
    color: '#000000', // s2-theme-exempt(#000000): tile data default, not chrome
    walkable: true,
    speed: 1.0,
    wall_height: 0,
    place_order: 0,
    prompt: '',
    valid_neighbors: []
  });

  useEffect(() => {
    if (editingTile) {
      setFormData({
        name: editingTile.name,
        color: editingTile.color,
        walkable: editingTile.walkable,
        speed: editingTile.speed,
        wall_height: editingTile.wall_height || 0,
        place_order: editingTile.place_order || 0,
        // `image` is deliberately NOT held here. There is no image input in
        // this form -- it was snapshotted at modal-open and sent straight back
        // on save, which reverted any texture approved in between. The texture
        // is owned by Approve (POST /api/tile-types/:id/image) and the PUT no
        // longer writes the column at all.
        prompt: editingTile.prompt || '',
        valid_neighbors: editingTile.valid_neighbors || [],
        // SOMET-342: the stored pin as one <select> value; split back into
        // ai_provider_mode/ai_provider_id on submit.
        provider_pin: pinToSelectValue(editingTile.ai_provider_mode, editingTile.ai_provider_id),
        // The biome art context the texture was generated with. Lives in the
        // generation panel below but is saved by THIS form, so it is held here
        // and passed down rather than kept as panel-local state.
        art_biome: editingTile.art_biome || ''
      });
    } else {
      setFormData({
        name: '',
        color: '#00ff00', // s2-theme-exempt(#00ff00): tile data default, not chrome
        walkable: true,
        speed: 1.0,
        wall_height: 0,
        place_order: 0,
        prompt: '',
        valid_neighbors: [],
        provider_pin: '',
        art_biome: ''
      });
    }
  }, [editingTile, isModalOpen]);

  const handleOpenAdd = () => {
    setEditingTile(null);
    setIsModalOpen(true);
  };

  const handleOpenEdit = (tile) => {
    setEditingTile(tile);
    setIsModalOpen(true);
  };

  const handleSubmit = (e) => {
    e.preventDefault();

    // F-025/SOMET-205: this used to only check that name was non-empty, so a
    // negative (or > 2) speed multiplier saved silently.
    const problem = validateTileType(formData);
    if (problem) {
      toast.error(problem);
      return;
    }

    // SOMET-342: provider_pin is form-only; the API takes the two columns.
    // Sent on every save including '', which is how a type gets unpinned.
    const { provider_pin, ...rest } = formData;
    const body = { ...rest, ...selectValueToPin(provider_pin) };

    if (editingTile) {
      updateMutation.mutate({ id: editingTile.id, ...body }, {
        onSuccess: () => setIsModalOpen(false)
      });
    } else {
      createMutation.mutate(body, {
        onSuccess: () => setIsModalOpen(false)
      });
    }
  };

  // F-027/SOMET-207: entity_types.spawn_tiles references this tile by name
  // with no server-side integrity check (DELETE /api/tile-types/:id has no
  // FK/consistency guard), so a delete here can silently orphan another
  // catalog's data. The honest fix is server-side; this is the bounded
  // client-side version -- name the entity types that still reference the
  // tile so the admin isn't deleting it blind.
  const handleDelete = (tile) => {
    const refs = entityTypesReferencingTile(tile.name, entityTypes);
    const warning = refs.length
      ? `Warning: entity type(s) ${refs.join(', ')} still list "${tile.name}" as a spawn tile. Deleting it will leave that reference dangling.\n\n`
      : '';
    if (window.confirm(`${warning}Are you sure you want to delete this tile type?`)) {
      deleteMutation.mutate(tile.id);
    }
  };

  const toggleNeighbor = (name) => {
    setFormData(prev => {
      const neighbors = prev.valid_neighbors.includes(name)
        ? prev.valid_neighbors.filter(n => n !== name)
        : [...prev.valid_neighbors, name];
      return { ...prev, valid_neighbors: neighbors };
    });
  };

  if (isLoadingTileTypes) return <AdminContainer><AdminLoading label="Loading tile types…" /></AdminContainer>;

  return (
    <AdminContainer>
      <Header>
        <h2>Tile Types Registry</h2>
        <HeaderActions>
          <BulkRegenerateButton kind="tiles" noun="tiles" count={tileTypes?.length || 0} />
          <MainButton onClick={handleOpenAdd}>
            <HiOutlinePlus style={{ marginRight: '8px' }} />
            Add New Tile
          </MainButton>
        </HeaderActions>
      </Header>

      <TileGrid>
        {tileTypes?.map(tile => (
          <TileCard key={tile.id}>
            <TileHeader>
              <TileInfo>
                {tileTextureUrl(tile)
                  ? <TextureBadge src={tileTextureUrl(tile)} alt={`${tile.name} texture`} />
                  : <ColorBadge color={tile.color} />}
                <TileName>{tile.name}</TileName>
              </TileInfo>
              <ActionButtons>
                <IconButton onClick={() => handleOpenEdit(tile)} title="Edit">
                  <HiOutlinePencil />
                </IconButton>
                <IconButton $delete onClick={() => handleDelete(tile)} title="Delete">
                  <HiOutlineTrash />
                </IconButton>
              </ActionButtons>
            </TileHeader>
            
            <TileStats>
              <StatItem>
                <span>Walkable</span>
                {tile.walkable ? 'YES' : 'NO'}
              </StatItem>
              <StatItem>
                <span>Speed Mult</span>
                {tile.speed}x
              </StatItem>
            </TileStats>

            {tile.prompt ? (
              <div style={{ fontSize: '1.1rem', opacity: 0.7, marginBottom: '1rem', fontStyle: 'italic' }}>
                “{tile.prompt.length > 60 ? tile.prompt.slice(0, 60) + '…' : tile.prompt}”
              </div>
            ) : null}

            <NeighborsList>
              <span>Valid Neighbors</span>
              <TagCloud>
                {tile.valid_neighbors?.length > 0 ? (
                  tile.valid_neighbors.map(n => <Tag key={n}>{n}</Tag>)
                ) : (
                  <span style={{ fontSize: '1rem', opacity: 0.5 }}>None defined</span>
                )}
              </TagCloud>
            </NeighborsList>
          </TileCard>
        ))}
      </TileGrid>

      {isModalOpen && (
        <Overlay>
          <Modal>
            <Header style={{ marginBottom: '1.5rem' }}>
              <h2>{editingTile ? 'Edit Tile Type' : 'Create New Tile'}</h2>
              <IconButton onClick={() => setIsModalOpen(false)}>
                <HiOutlineXMark />
              </IconButton>
            </Header>
            
            <Form onSubmit={handleSubmit}>
              <FormGroup>
                <label>Name</label>
                <Input 
                  value={formData.name} 
                  onChange={e => setFormData({...formData, name: e.target.value.toLowerCase().replace(/\s+/g, '')})}
                  placeholder="e.g. lava"
                  disabled={editingTile}
                />
              </FormGroup>
              
              <FormGroup>
                <label>Color</label>
                <input 
                  type="color"
                  value={formData.color}
                  onChange={e => setFormData({...formData, color: e.target.value})}
                  style={{ height: '40px', cursor: 'pointer' }}
                />
              </FormGroup>

              <FormGroup>
                <label>Prompt (for AI texture generation)</label>
                <textarea
                  rows={3}
                  value={formData.prompt}
                  onChange={e => setFormData({ ...formData, prompt: e.target.value })}
                  placeholder="e.g. molten glowing lava, cracked crust"
                />
              </FormGroup>

              {/* Keyed by id so switching tiles remounts the panel: without it
                  React reuses the instance and the next tile inherits this
                  one's provider choice, biome and in-flight job id. */}
              {editingTile && (
                <TileSpritePanel
                  key={editingTile.id}
                  tile={editingTile}
                  biome={formData.art_biome ?? ''}
                  onBiomeChange={(v) => setFormData({ ...formData, art_biome: v })}
                />
              )}

              <div style={{ display: 'flex', gap: '2rem' }}>
                <CheckboxGroup>
                  <input 
                    type="checkbox"
                    checked={formData.walkable}
                    onChange={e => setFormData({...formData, walkable: e.target.checked})}
                  />
                  <label>Walkable</label>
                </CheckboxGroup>

                <FormGroup style={{ flex: 1 }}>
                  <label>Speed (0 - 2)</label>
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    max="2"
                    value={formData.speed}
                    onChange={e => setFormData({...formData, speed: parseFloat(e.target.value)})}
                  />
                </FormGroup>
              </div>

              <div style={{ display: 'flex', gap: '2rem' }}>
                <FormGroup style={{ flex: 1 }}>
                  <label>Wall Height</label>
                  <input
                    type="number"
                    step="1"
                    min="0"
                    value={formData.wall_height}
                    onChange={e => setFormData({...formData, wall_height: parseInt(e.target.value, 10) || 0})}
                  />
                </FormGroup>

                <FormGroup style={{ flex: 1 }}>
                  <label>Place Order</label>
                  <input
                    type="number"
                    step="1"
                    min="0"
                    value={formData.place_order}
                    onChange={e => setFormData({...formData, place_order: parseInt(e.target.value, 10) || 0})}
                  />
                </FormGroup>
              </div>

              <FormGroup>
                <ProviderPinField
                  value={formData.provider_pin ?? ''}
                  onChange={(v) => setFormData({ ...formData, provider_pin: v })}
                />
              </FormGroup>

              <FormGroup>
                <label>Valid Neighbors</label>
                <MultiSelect>
                  {tileTypes?.map(t => (
                    <div key={t.name} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '1rem' }}>
                      <input 
                        type="checkbox"
                        checked={formData.valid_neighbors.includes(t.name)}
                        onChange={() => toggleNeighbor(t.name)}
                      />
                      {t.name}
                    </div>
                  ))}
                </MultiSelect>
              </FormGroup>

              <FormActions>
                <SecondaryButton type="button" onClick={() => setIsModalOpen(false)}>Cancel</SecondaryButton>
                <MainButton type="submit" disabled={createMutation.isPending || updateMutation.isPending}>
                  {editingTile ? 'Save Changes' : 'Create Tile'}
                </MainButton>
              </FormActions>
            </Form>
          </Modal>
        </Overlay>
      )}
    </AdminContainer>
  );
}

const Input = styled.input``; // Redundant but avoids reference error if used in code above

export default TileTypesAdmin;
