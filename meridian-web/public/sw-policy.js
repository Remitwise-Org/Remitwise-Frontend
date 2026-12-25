const CACHEABLE_API_ALLOWLIST = ['/api/pool/stats', '/api/pool/leaderboard']

function isCacheableApi(url) {
  return CACHEABLE_API_ALLOWLIST.some((p) => url.pathname === p || url.pathname.startsWith(p + '/'))
}

function shouldCacheResponse(response) {
  if (!response || !response.ok) return false
  if (response.status < 200 || response.status >= 300) return false
  const cc = (response.headers.get('Cache-Control') || '').toLowerCase()
  if (cc.includes('no-store') || cc.includes('private')) return false
  if (response.headers.get('Set-Cookie')) return false
  return true
}

if (typeof self !== 'undefined') {
  self.isCacheableApi = isCacheableApi
  self.shouldCacheResponse = shouldCacheResponse
  self.CACHEABLE_API_ALLOWLIST = CACHEABLE_API_ALLOWLIST
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { CACHEABLE_API_ALLOWLIST, isCacheableApi, shouldCacheResponse }
}
EOF