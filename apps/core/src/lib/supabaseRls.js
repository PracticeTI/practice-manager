export function isSupabaseConnectionString(connectionString) {
  if (!connectionString) return false
  try {
    const { hostname } = new URL(connectionString)
    return hostname.includes('supabase.co')
  } catch {
    return false
  }
}

export function isLocalPostgresConnectionString(connectionString) {
  if (!connectionString) return false
  try {
    const { hostname } = new URL(connectionString)
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1'
  } catch {
    return false
  }
}
