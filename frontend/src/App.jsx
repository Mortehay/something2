import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ReactQueryDevtools } from "@tanstack/react-query-devtools";
import { Toaster } from "react-hot-toast";
import GlobalStyles from "./styles/GlobalStyles";
import LoginRoute from "./pages/LoginRoute";
import VerifyEmail from "./pages/VerifyEmail";
import ConfirmEmail from "./pages/ConfirmEmail";
import Profile from "./pages/Profile";
import ResetPassword from "./pages/ResetPassword";
import PageNotFound from "./pages/PageNotFound";
import AppLayout from "./ui/AppLayout";
import RequireAuth from "./ui/RequireAuth";
import RequireAdmin from "./ui/RequireAdmin";
import GameShell from "./games/something2/GameShell";
import GameView from "./games/something2/GameView";
import TileTypesAdmin from "./games/something2/TileTypesAdmin";
import ArtConsoleAdmin from "./games/something2/ArtConsoleAdmin";
import SpriteConsoleAdmin from "./games/something2/SpriteConsoleAdmin";
import AudioAdmin from "./games/something2/AudioAdmin";
import EntityTypesAdmin from "./games/something2/EntityTypesAdmin";
import ItemTypesAdmin from "./games/something2/ItemTypesAdmin";
import MapsAdmin from "./games/something2/MapsAdmin";
import BiomesAdmin from "./games/something2/BiomesAdmin";
import MapGraphAdmin from "./games/something2/MapGraphAdmin";
import WorldGenAdmin from "./games/something2/WorldGenAdmin";
import SeedExportAdmin from "./games/something2/SeedExportAdmin";
import BoardAdmin from "./games/something2/BoardAdmin";
import InviteRequestsAdmin from "./games/something2/InviteRequestsAdmin";
import TunnelsAdmin from "./games/something2/TunnelsAdmin";
import ImagesAdmin from "./games/something2/ImagesAdmin";
import ForgeAssetsAdmin from "./games/something2/ForgeAssetsAdmin";
import SettingsAdmin from "./games/something2/SettingsAdmin";
// Explicit extension on purpose: playerWorldMap.js sits next to PlayerWorldMap.jsx, and on a
// case-insensitive filesystem (Windows) an extension-less import resolved to the .js file, so
// the World Map tab mounted a pure function and rendered nothing.
import PlayerWorldMap from "./games/something2/PlayerWorldMap.jsx";
import CreatureBehaviorsAdmin from "./games/something2/CreatureBehaviorsAdmin";
import VfxEffectsAdmin from './games/something2/VfxEffectsAdmin.jsx';
import AuraEffectsAdmin from './games/something2/AuraEffectsAdmin.jsx';
import BuffAurasAdmin from './games/something2/BuffAurasAdmin.jsx';
import ProgressionAdmin from './games/something2/ProgressionAdmin.jsx';
import SkillTreeAdmin from './games/something2/SkillTreeAdmin.jsx';

import { DarkModeProvider } from "./context/DarkModeContext";
import { AuthProvider } from "./context/AuthContext";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60 * 1000,
    },
  },
});

function App() {
  return (
    <DarkModeProvider>
      <QueryClientProvider client={queryClient}>
        <ReactQueryDevtools />
        <GlobalStyles />
        <BrowserRouter>
          <AuthProvider>
            <Routes>
              <Route path="login" element={<LoginRoute />} />
              <Route path="verify-email/:token" element={<VerifyEmail />} />
              <Route path="confirm-email/:token" element={<ConfirmEmail />} />
              <Route path="reset-password/:token" element={<ResetPassword />} />

              <Route element={<RequireAuth />}>
                <Route element={<AppLayout />}>
                  <Route index element={<Navigate replace to="game" />} />

                  {/* Layout route: owns the canvas and the Game instance, so
                      navigating between its children never tears down the
                      running world. See GameShell's canvas comment. */}
                  <Route path="game" element={<GameShell />}>
                    <Route index element={<GameView />} />
                    {/* A SIBLING of the RequireAdmin block, not inside it:
                        this is the player-facing fog-of-war map. */}
                    <Route path="map" element={<PlayerWorldMap />} />
                    {/* Player-facing too: beside, not inside, the RequireAdmin block. */}
                    <Route path="profile" element={<Profile />} />
                    <Route element={<RequireAdmin />}>
                      <Route path="tiles" element={<TileTypesAdmin />} />
                      <Route path="entities" element={<EntityTypesAdmin />} />
                      <Route path="items" element={<ItemTypesAdmin />} />
                      <Route path="maps" element={<MapsAdmin />} />
                      <Route path="biomes" element={<BiomesAdmin />} />
                      <Route path="creature-behaviors" element={<CreatureBehaviorsAdmin />} />
                      <Route path="vfx" element={<VfxEffectsAdmin />} />
                      <Route path="auras" element={<AuraEffectsAdmin />} />
                      <Route path="buffs" element={<BuffAurasAdmin />} />
                      <Route path="world-map" element={<MapGraphAdmin />} />
                      <Route path="generated-worlds" element={<WorldGenAdmin />} />
                      <Route path="admin/progression" element={<ProgressionAdmin />} />
                      <Route path="admin/skill-tree" element={<SkillTreeAdmin />} />
                      <Route path="art" element={<ArtConsoleAdmin />} />
                      <Route path="sprites" element={<SpriteConsoleAdmin />} />
                      <Route path="audio" element={<AudioAdmin />} />
                      <Route path="board" element={<BoardAdmin />} />
                      <Route path="invites" element={<InviteRequestsAdmin />} />
                      <Route path="tunnels" element={<TunnelsAdmin />} />
                      <Route path="images" element={<ImagesAdmin />} />
                      <Route path="seed-export" element={<SeedExportAdmin />} />
                      <Route path="forge-assets" element={<ForgeAssetsAdmin />} />
                      <Route path="settings" element={<SettingsAdmin />} />
                    </Route>
                  </Route>
                </Route>
              </Route>

              <Route path="*" element={<PageNotFound />} />
            </Routes>
          </AuthProvider>
        </BrowserRouter>
        <Toaster position="top-center" gutter={2} containerStyle={{ margin: '8px' }}
          toastOptions={{
            success: { duration: 3000 },
            error: { duration: 5000 },
            style: {
              fontSize: '16px',
              maxWidth: '500px',
              padding: '16px 24px',
              backgroundColor: 'var(--color-grey-0)',
              color: 'var(--color-grey-700)',
            }
          }}
        />
      </QueryClientProvider>
    </DarkModeProvider>
  )
}

export default App
