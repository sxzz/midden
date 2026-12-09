export const REPOSITORY = 'https://github.com/sxzz/midden'
// Twin of REVISION in server/src/telegram/commands.ts, which cannot import a
// shared runtime value. 40 hex (SHA-1) or 64 (SHA-256) object names.
const REVISION = /^([\da-f]{40}|[\da-f]{64})(-dirty)?$/

/**
 * About: the build's commit, short and linked as the bot's /start shows it
 * (anything else, such as `dev`, as it is), and when it was built (ISO).
 * `url` is where Version leads: that commit, or the repository's commits when
 * the build knows none.
 */
export function buildFacts(version: string, builtAt: string) {
  const match = REVISION.exec(version)
  const commitURL = match ? `${REPOSITORY}/commit/${match[1]}` : ''
  return {
    version: match ? match[1]!.slice(0, 7) + (match[2] ?? '') : version,
    commitURL,
    url: commitURL || `${REPOSITORY}/commits/main`,
    builtAt,
  }
}
