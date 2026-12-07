// @vitest-environment node
import { globSync, readFileSync } from 'node:fs'
import { createGenerator } from 'unocss'
import { expect, test } from 'vitest'
import config from '../uno.config.ts'

// UnoCSS reads every word of a template as a possible utility, so a class
// of a component's own CSS that is also a utility's name (`.sticky`,
// `.hidden`, `.icon-button`) gets the utility's global rule as well, on
// top of its own. A component's own classes keep names UnoCSS has no
// rule for.
const CLASS = /\.(-?[a-z_][\w-]*)/gi
const STYLE = /<style[^>]*>([\s\S]*?)<\/style>/g
const COMMENT = /\/\*[\s\S]*?\*\//g

test('no class of a component is also a UnoCSS utility', async () => {
  const uno = await createGenerator(config)
  const clashes: string[] = []
  for (const file of globSync('src/**/*.vue')) {
    const source = readFileSync(file, 'utf8')
    const names = new Set<string>()
    for (const [, css] of source.matchAll(STYLE))
      for (const [, name] of css.replaceAll(COMMENT, '').matchAll(CLASS))
        names.add(name)
    if (!names.size) continue
    const { matched } = await uno.generate([...names].join(' '), {
      preflights: false,
    })
    for (const name of matched) clashes.push(`${file}: .${name}`)
  }
  expect(clashes).toEqual([])
})

// presetWind4's `touch-pan-*` and `touch-pinch-zoom` combine registered
// custom properties that have no initial value, so the declaration is
// invalid and the element is left at `auto` (UNOCSS.md).
test('no template uses the touch-action utilities built from variables', () => {
  const uses = globSync('src/**/*.vue').flatMap((file) =>
    [
      ...readFileSync(file, 'utf8').matchAll(
        /(?<![\w[:-])touch-(?:pan-[a-z]+|pinch-zoom|manipulation)\b/g,
      ),
    ].map(([name]) => `${file}: ${name}`),
  )
  expect(uses).toEqual([])
})
