import { validatePassword } from './password'

export class AuthInputError extends Error {
  constructor(message: string) { super(message); this.name = 'AuthInputError' }
}

export interface SignupInput { email: string; displayName: string; password: string }
export interface LoginInput { email: string; password: string }

export function normalizeEmail(value: unknown): string {
  if (typeof value !== 'string') throw new AuthInputError('Email is invalid')
  const email = value.trim().toLowerCase()
  if (Buffer.byteLength(email, 'utf8') > 254 || !/^[^\s@<>]+@[^\s@<>.]+(?:\.[^\s@<>.]+)+$/.test(email) || /[\u0000-\u001f\u007f]/.test(email)) {
    throw new AuthInputError('Email is invalid')
  }
  return email
}

function exactObject(value: unknown, fields: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AuthInputError('Request body must be an object')
  const object = value as Record<string, unknown>
  if (Object.keys(object).length !== fields.length || Object.keys(object).some((key) => !fields.includes(key))) {
    throw new AuthInputError('Request contains unsupported or missing fields')
  }
  return object
}

function readPassword(value: unknown): string {
  try { validatePassword(value) } catch (error) {
    throw new AuthInputError(error instanceof Error ? error.message : 'Password is invalid')
  }
  return value
}

export function parseSignupInput(value: unknown): SignupInput {
  const object = exactObject(value, ['email', 'displayName', 'password'])
  if (typeof object.displayName !== 'string') throw new AuthInputError('Display name is invalid')
  const displayName = object.displayName.trim()
  const displayLength = Array.from(displayName).length
  if (!displayName || displayLength > 80 || /[\u0000-\u001f\u007f]/.test(displayName)) {
    throw new AuthInputError('Display name must contain 1 through 80 valid characters')
  }
  return { email: normalizeEmail(object.email), displayName, password: readPassword(object.password) }
}

export function parseLoginInput(value: unknown): LoginInput {
  const object = exactObject(value, ['email', 'password'])
  return { email: normalizeEmail(object.email), password: readPassword(object.password) }
}

export function parseSimulatorAction(value: unknown): 'start' | 'stop' | 'step' {
  const object = exactObject(value, ['action'])
  if (object.action !== 'start' && object.action !== 'stop' && object.action !== 'step') {
    throw new AuthInputError('Simulator action must be start, stop or step')
  }
  return object.action
}
