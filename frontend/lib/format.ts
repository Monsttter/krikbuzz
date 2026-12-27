export function nowTime() {
  return new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
}

export function strikeRate(runs: number, balls: number) {
  return balls === 0 ? '0.0' : ((runs / balls) * 100).toFixed(1)
}

export function economy(runs: number, overs: string) {
  const [o, b = '0'] = overs.split('.')
  const balls = Number(o) * 6 + Number(b)
  return balls === 0 ? '0.00' : ((runs / balls) * 6).toFixed(2)
}
