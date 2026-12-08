// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 Infenia Private Limited
// Offline test of client.ts yukta(): the same calls against a server of the older API and one that has only /api/v1.
import { expect, test } from 'bun:test'
import { oldStatuses, toV1, yukta } from '../src/client.ts'

async function withServer(answer: (path: string) => Response, f: (base: string, seen: string[]) => Promise<void>): Promise<void> {
  const seen: string[] = []
  const srv = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      const u = new URL(req.url)
      seen.push(`${req.method} ${u.pathname}${u.search}`)
      return answer(u.pathname)
    },
  })
  try {
    await f(`http://127.0.0.1:${srv.port}`, seen)
  } finally {
    srv.stop(true)
  }
}

test('an older server: its paths and answers as they are, also its 404 (the web app may answer the meta path with a page)', () =>
  withServer(
    (p) =>
      p === '/api/executions'
        ? Response.json({ data: [{ status: 'SUCCESS' }] })
        : p === '/api/v1/meta'
          ? new Response('<html></html>')
          : new Response('{"message":"gone"}', { status: 404 }),
    async (base, seen) => {
      expect(JSON.parse((await yukta('GET', base, '/api/executions')).body)).toEqual({ data: [{ status: 'SUCCESS' }] })
      expect(seen).toEqual(['GET /api/executions'])
      expect(await yukta('GET', base, '/api/sessions/s/approvals')).toEqual({ code: 404, body: '{"message":"gone"}' })
    },
  ))

test('a v1 server: found once, then pages, statuses and problems read as before', () =>
  withServer(
    (p) =>
      p === '/api/v1/meta'
        ? Response.json({ data: { apiVersion: 1 } })
        : p === '/api/v1/executions'
          ? Response.json({ data: { items: [{ status: 'FAILED' }, { status: 'RUNNING' }], nextCursor: 'c' } })
          : p === '/api/v1/executions/e'
            ? Response.json({ status: 'SUCCEEDED', tasks: [{ status: 'FAILED', metadata: { outcome: 'FAILED' } }] })
            : p.startsWith('/api/v1/')
              ? Response.json({ title: 'Conflict', detail: 'has ended' }, { status: 409 })
              : new Response('', { status: 404 }),
    async (base, seen) => {
      const body = async (m: string, p: string) => JSON.parse((await yukta(m, base, p)).body)
      expect(await body('GET', '/api/executions?limit=1000')).toEqual({ data: [{ status: 'FAILURE' }, { status: 'RUNNING' }] })
      expect(await body('GET', '/api/executions/e')).toEqual({
        data: { status: 'SUCCESS', tasks: [{ status: 'FAILURE', metadata: { outcome: 'FAILED' } }] },
      })
      expect((await body('POST', '/api/executions/e/stop?tree=true')).message).toBe('has ended')
      expect(seen).toEqual([
        'GET /api/executions?limit=1000',
        'GET /api/v1/meta',
        'GET /api/v1/executions?limit=1000',
        'GET /api/v1/executions/e',
        'POST /api/v1/executions/e/stop?tree=true',
      ])
    },
  ))

test('the verb and flag paths of a node become resources', () => {
  const n = '/api/executions/e/nodes/n'
  const v = '/api/v1/executions/e/nodes/n'
  expect(toV1('POST', `${n}/step/enable`)).toEqual(['PUT', `${v}/step-mode`])
  expect(toV1('POST', `${n}/step/disable`)).toEqual(['DELETE', `${v}/step-mode`])
  expect(toV1('POST', `${n}/step`)).toEqual(['POST', `${v}/steps`])
  expect(toV1('POST', `${n}/skip?skip=true`)).toEqual(['PUT', `${v}/skip`])
  expect(toV1('POST', `${n}/skip?skip=false`)).toEqual(['DELETE', `${v}/skip`])
  expect(toV1('POST', `${n}/retry`)).toEqual(['POST', `${v}/retry`])
})

test('oldStatuses leaves anything else alone', () => {
  for (const v of [null, undefined, 'FAILED', 3, { status: 4 }, { status: 'CANCELLED' }]) expect(oldStatuses(v)).toEqual(v)
})
