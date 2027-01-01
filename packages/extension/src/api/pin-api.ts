import { apiClient } from '@/lib/api'

/** The server's half of a PIN unlock: packages/api/README.md, "PIN unlock" */

const pinPath = (pinId: string) => `/pin/${encodeURIComponent(pinId)}`

export const putPinShare = (
  pinId: string,
  body: { proof: string; share: string }
) => apiClient<{ ok: true }>(pinPath(pinId), { method: 'PUT', body })

/** Fails with 403 for a wrong PIN, and 404 once the server deleted its half */
export const fetchPinShare = (pinId: string, proof: string) =>
  apiClient<{ share: string }>(`${pinPath(pinId)}/unlock`, {
    method: 'POST',
    body: { proof }
  }).then((r) => r.data.share)

export const deletePinShare = (pinId: string) =>
  apiClient<{ ok: true }>(pinPath(pinId), { method: 'DELETE' })
