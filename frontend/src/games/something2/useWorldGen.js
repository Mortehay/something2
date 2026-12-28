import { useMutation } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { authHeaders, apiFetch } from "./src/js/net/auth.js";
import { API_URL } from "../../config.js";

// The error keeps the route's `code`: a save's 409 `exists` asks to confirm an overwrite
// rather than failing.
async function readError(res, fallback) {
  const body = await res.json().catch(() => ({}));
  return Object.assign(new Error(body.error || fallback), {
    code: body.code || null, status: res.status, errors: body.errors || null,
  });
}

// Preview generates on the backend and validates against this database; save writes
// seeds/maps/<slug>.map.json for the Seed / Export Maps group.
async function postLocal(path, body, fallback) {
  const res = await apiFetch(`${API_URL}/api/world-gen/local/${path}`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await readError(res, fallback);
  return res.json();
}

export function useLocalPreview() {
  return useMutation({
    mutationFn: (body) => postLocal("preview", body, "Failed to generate the region"),
    onError: (err) => toast.error(err.message),
  });
}

// A 409 is NOT toasted: the tab turns it into an overwrite confirmation.
export function useLocalSave() {
  return useMutation({
    mutationFn: ({ name, params, overwrite = false }) =>
      postLocal("save", { name, params, overwrite }, "Failed to save the map spec"),
    onSuccess: (data) => toast.success(`Saved seeds/maps/${data.file}`),
    onError: (err) => { if (err.code !== "exists") toast.error(err.message); },
  });
}
