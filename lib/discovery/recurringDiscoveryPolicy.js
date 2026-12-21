export const WEEKLY_DISCOVERY_FREQUENCY_HOURS = 156
export const WEEKLY_DISCOVERY_RUNNER_MINUTES = 120
export const WEEKLY_DISCOVERY_WORK_MINUTES = 115
export const WEEKLY_DISCOVERY_MAX_MONTHLY_RUNS = 5

// Compute the next local Monday 06:00, including the US daylight-saving shift.
const localDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' })
const localHour = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' })

export function nextWeeklyDiscoveryTime(now) {
  const time = new Date(now)
  if (!Number.isFinite(time.getTime())) return null
  const parts = Object.fromEntries(localDate.formatToParts(time).map(({ type, value }) => [type, value]))
  const day = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)))
  day.setUTCDate(day.getUTCDate() + (8 - day.getUTCDay()) % 7)
  const mondayAtSix = () => {
    day.setUTCHours(10)
    if (localHour.format(day) !== '06') day.setUTCHours(11)
    return day.toISOString()
  }
  let next = mondayAtSix()
  if (Date.parse(next) < time.getTime()) { day.setUTCDate(day.getUTCDate() + 7); next = mondayAtSix() }
  return next
}
