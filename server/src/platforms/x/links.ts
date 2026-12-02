/**
 * A post's link. X opens a post under any name before `/status/`, so the
 * name is only part of the link, never its author; `x` stands in where no
 * name was written.
 */
export const postURL = (id: string, name = 'x'): string =>
  `https://x.com/${name}/status/${id}`
