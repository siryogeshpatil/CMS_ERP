/** A date as YYYY-MM-DD, by UTC. */
export const isoDate = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Today's date in an institution's time zone (Indian time when it has none). Reports count records
 * by the institution's day, which can differ from the browser's or UTC's day around midnight.
 */
export function todayIn(timezone?: string | null) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone || 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  } catch {
    return isoDate(new Date());
  }
}
