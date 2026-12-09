import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { audit } from './check-dead-settings.mjs'

test('URLs in template literals cannot hide live settings or turn text into a consumer', t => {
  const temp = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'whale-audit-'))
  t.after(() => temp.remove())
  const hostPath = path.join(temp.path, 'host.js')
  const clientPath = path.join(temp.path, 'client.js')
  fs.writeFileSync(hostPath, 'function soundEventsDefaults() {\n  return { question: { soundOn:true, lines:[] } }\n}')
  fs.writeFileSync(clientPath, [
    'const url = `https://example.com`',
    'if (settings.soundOn) play()',
    'const text = `ignored .lines` // settings.lines',
  ].join('\n'))
  assert.deepEqual(audit({clientPath, hostPath}).dead.map(r => r.id), ['events.question.lines'])
})
