export interface AuthUser {
  id: number
  username: string
  first_name: string | null
  role: string
}

export interface ManagedUser {
  id: number
  username: string
  first_name: string | null
  role: string
  is_active: boolean
  last_login_at: string | null
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...options?.headers },
    credentials: 'include', // always send cookies
    ...options,
  })
  if (res.status === 204 || res.headers.get('content-length') === '0') {
    return undefined as T
  }
  if (!res.ok) {
    const text = await res.text()
    let detail = text
    try { detail = JSON.parse(text).detail ?? text } catch { /* use raw text */ }
    throw new Error(detail)
  }
  return res.json()
}

export const apiLogin = (username: string, pin: string) =>
  request<AuthUser>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, pin }),
  })

export const apiRegister = (username: string, first_name: string, pin: string, confirm_pin: string) =>
  request<AuthUser>('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ username, first_name, pin, confirm_pin }),
  })

export const apiUpdateMe = (updates: { first_name?: string; pin?: string; current_pin?: string }) =>
  request<AuthUser>('/api/auth/me', {
    method: 'PATCH',
    body: JSON.stringify(updates),
  })

export const apiKioskLogin = () =>
  request<AuthUser>('/api/auth/kiosk', { method: 'POST' })

export const apiLogout = () =>
  request<void>('/api/auth/logout', { method: 'POST' })

export const apiMe = () =>
  request<AuthUser | { role: 'guest' }>('/api/auth/me')

export const apiListUsers = () =>
  request<ManagedUser[]>('/api/auth/users')

export const apiCreateUser = (username: string, pin: string, role: string) =>
  request<ManagedUser>('/api/auth/users', {
    method: 'POST',
    body: JSON.stringify({ username, pin, role }),
  })

export const apiUpdateUser = (id: number, updates: { pin?: string; role?: string; is_active?: boolean }) =>
  request<ManagedUser>(`/api/auth/users/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(updates),
  })

export const apiDeleteUser = (id: number) =>
  request<void>(`/api/auth/users/${id}`, { method: 'DELETE' })
