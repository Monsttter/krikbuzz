import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'
import { createUser } from '../auth/user.repository'
import { hashPassword } from '../auth/password'
import { parseSignupInput } from '../auth/validation'
import { pool } from '../config/database'

function readHidden(prompt: string): Promise<string> {
  if (!stdin.isTTY || typeof stdin.setRawMode !== 'function') throw new Error('Admin provisioning requires an interactive terminal for hidden password input')
  return new Promise((resolve, reject) => {
    let value = ''
    stdout.write(prompt)
    stdin.setRawMode(true)
    stdin.setEncoding('utf8')
    stdin.resume()
    const restore = () => { stdin.off('data', onData); stdin.setRawMode(false); stdout.write('\n') }
    const onData = (chunk: string | Buffer) => {
      for (const character of String(chunk)) {
        if (character === '\u0003') { restore(); reject(new Error('Admin provisioning cancelled')); return }
        if (character === '\r' || character === '\n') { restore(); resolve(value); return }
        if (character === '\u007f' || character === '\b') value = Array.from(value).slice(0, -1).join('')
        else value += character
      }
    }
    stdin.on('data', onData)
  })
}

async function main(): Promise<void> {
  const prompts = createInterface({ input: stdin, output: stdout })
  try {
    const email = await prompts.question('Admin email: ')
    const displayName = await prompts.question('Admin display name: ')
    const confirmation = await prompts.question('Type CREATE ADMIN to confirm provisioning: ')
    if (confirmation !== 'CREATE ADMIN') throw new Error('Admin provisioning was not confirmed')
    prompts.close()
    const password = await readHidden('Admin password (hidden): ')
    const confirmPassword = await readHidden('Confirm admin password (hidden): ')
    if (password !== confirmPassword) throw new Error('Passwords do not match')
    const input = parseSignupInput({ email, displayName, password })
    const passwordHash = await hashPassword(input.password)
    const user = await createUser({ email: input.email, displayName: input.displayName, passwordHash, role: 'admin' })
    console.log(`Admin account created for ${user.email} (id ${user.id}).`)
  } finally {
    prompts.close()
    await pool.end()
  }
}

main().catch((error: unknown) => {
  if (error && typeof error === 'object' && 'code' in error && error.code === '23505') {
    console.error('An account with that email already exists. No existing account was changed.')
  } else console.error(error instanceof Error ? error.message : 'Admin provisioning failed')
  process.exitCode = 1
})
