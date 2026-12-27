/**
 * ‹ Home (the crew app's build only), with how many things saved in the crew
 * app aren't sent yet (docs/crew-app-handoff.md §16): something saved there
 * with no signal, a medical report say, must not sit unseen while someone
 * works on the map. No count when nothing waits, or with no crew app script.
 */
export function HomeLink({ waiting }: { waiting: number }) {
  const label =
    waiting > 0
      ? `Back to the crew app. ${waiting} ${waiting === 1 ? 'thing' : 'things'} saved there not sent yet.`
      : 'Back to the crew app'
  return (
    <a className="btn home-link" href="/" aria-label={label}>
      ‹ Home
      {waiting > 0 && (
        <span className="home-count" aria-hidden="true">
          {waiting > 99 ? '99+' : waiting}
        </span>
      )}
    </a>
  )
}
