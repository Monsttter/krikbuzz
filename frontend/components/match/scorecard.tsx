import { economy, strikeRate } from '@/lib/format'
import type { Match } from '@/lib/types'
import { cn } from '@/lib/utils'

export function Scorecard({ match }: { match: Match }) {
  const innings = match.currentInnings
  const extras = innings.extras
  const extrasTotal = extras.wides + extras.noBalls + extras.legByes + extras.byes

  return (
    <div className="flex flex-col gap-6">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[520px] text-sm">
          <caption className="sr-only">{innings.team.name} batting</caption>
          <thead>
            <tr className="border-b border-border text-left text-[11px] tracking-[0.12em] text-muted-foreground">
              <th scope="col" className="py-2 pr-3 font-medium">BATTER</th>
              {['R', 'B', '4S', '6S', 'SR'].map((h) => (
                <th key={h} scope="col" className="px-2 py-2 text-right font-medium">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {innings.batters.map((b) => (
              <tr key={b.id} className={cn('border-b border-border/60', b.notOut && 'bg-primary/5')}>
                <th scope="row" className="py-3 pr-3 text-left font-normal">
                  <span className="font-medium">
                    {b.name}
                    {b.notOut && <span className="text-primary">*</span>}
                  </span>
                  <span className="block text-xs text-muted-foreground">{b.notOut ? 'not out' : b.dismissal}</span>
                </th>
                <td className="px-2 py-3 text-right font-mono font-semibold tabular-nums">{b.runs}</td>
                <td className="px-2 py-3 text-right font-mono text-muted-foreground tabular-nums">{b.balls}</td>
                <td className="px-2 py-3 text-right font-mono tabular-nums">{b.fours}</td>
                <td className="px-2 py-3 text-right font-mono tabular-nums">{b.sixes}</td>
                <td className="px-2 py-3 text-right font-mono text-muted-foreground tabular-nums">{strikeRate(b.runs, b.balls)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="text-xs text-muted-foreground">
              <td className="py-3" colSpan={6}>
                Extras {extrasTotal} (wd {extras.wides}, nb {extras.noBalls}, lb {extras.legByes}, b {extras.byes}) · Total{' '}
                <span className="font-mono text-foreground">
                  {innings.runs}/{innings.wickets} ({innings.overs})
                </span>
              </td>
            </tr>
          </tfoot>
        </table>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[520px] text-sm">
          <caption className="sr-only">{match.bowlingTeam.name} bowling</caption>
          <thead>
            <tr className="border-b border-border text-left text-[11px] tracking-[0.12em] text-muted-foreground">
              <th scope="col" className="py-2 pr-3 font-medium">BOWLER</th>
              {['O', 'M', 'R', 'W', 'ECON'].map((h) => (
                <th key={h} scope="col" className="px-2 py-2 text-right font-medium">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {innings.bowlers.map((b) => (
              <tr key={b.id} className="border-b border-border/60">
                <th scope="row" className="py-3 pr-3 text-left font-medium">
                  {b.name}
                  {b.current && <span className="ml-2 text-[10px] font-semibold text-primary">BOWLING</span>}
                </th>
                <td className="px-2 py-3 text-right font-mono tabular-nums">{b.overs}</td>
                <td className="px-2 py-3 text-right font-mono tabular-nums">{b.maidens}</td>
                <td className="px-2 py-3 text-right font-mono tabular-nums">{b.runs}</td>
                <td className="px-2 py-3 text-right font-mono font-semibold tabular-nums">{b.wickets}</td>
                <td className="px-2 py-3 text-right font-mono text-muted-foreground tabular-nums">{economy(b.runs, b.overs)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div>
        <h3 className="mb-3 text-[11px] font-medium tracking-[0.14em] text-muted-foreground">FALL OF WICKETS</h3>
        <ol className="flex flex-wrap gap-2">
          {innings.fallOfWickets.map((f) => (
            <li key={f.wicket} className="rounded-lg border border-border px-3 py-2 text-xs">
              <span className="font-mono font-semibold tabular-nums">
                {f.score}-{f.wicket}
              </span>{' '}
              <span className="text-muted-foreground">
                {f.batter}, {f.over} ov
              </span>
            </li>
          ))}
        </ol>
      </div>
    </div>
  )
}
