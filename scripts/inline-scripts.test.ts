import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inlineScriptSources } from './inline-scripts.ts'

test('hashes each inline script and no script with a source', () => {
  const html = `<head><script>a()</script>
<script type="module" src="/main.js"></script></head>`
  assert.deepEqual(inlineScriptSources(html), [
    "'sha256-qVpDBgj7bpq5hMAcGp3AOc79J3Y1Z4HvySTwKrWDoy4='",
  ])
})
