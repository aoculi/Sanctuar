export const generateHeaders = (
  token: string,
  extra: Record<string, string> = {}
) => ({
  headers: {
    Authorization: `Bearer ${token}`,
    ...extra
  }
})
