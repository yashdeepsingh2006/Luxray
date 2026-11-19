import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { decodeEnvelope, encodeEnvelope } from '../dist/envelope.js';

const envelope = {
  envelope: 1 as const,
  kind: 'task' as const,
  agentId: 'agent_1',
  workspaceId: 'ws_1',
  sentAt: 1_700_000_000_000,
  payload: { type: 'task.offer', taskId: 'task_1' },
};

describe('stream envelope', () => {
  it('round-trips a record', () => {
    const decoded = decodeEnvelope<{ type: string }>(encodeEnvelope(envelope), 'task');
    assert.deepEqual(decoded, envelope);
  });

  it('rejects a record delivered to the wrong stream', () => {
    assert.throws(
      () => decodeEnvelope(encodeEnvelope(envelope), 'report'),
      /Expected a report record, got task/,
    );
  });

  it('accepts either kind when a topic deliberately carries both', () => {
    const result = {
      ...envelope,
      agentId: 'agent_1',
      kind: 'result' as const,
      payload: { taskId: 'task_1', sequence: 1 },
    };

    const decoded = decodeEnvelope<{ sequence: number }>(
      encodeEnvelope(result),
      ['report', 'result'],
    );
    assert.equal(decoded.kind, 'result');
    assert.equal(decoded.payload.sequence, 1);

    assert.throws(
      () => decodeEnvelope(encodeEnvelope(envelope), ['report', 'result']),
      /Expected a report or result record, got task/,
    );
  });

  it('rejects anything it cannot fully trust', () => {
    const cases: Array<[unknown, RegExp]> = [
      ['not json', /not JSON/],
      ['[]', /not an object/],
      [{ ...envelope, envelope: 2 }, /Unsupported envelope version/],
      [{ ...envelope, kind: 'mystery' }, /Unknown stream kind/],
      [{ ...envelope, agentId: '' }, /no agentId/],
      [{ ...envelope, workspaceId: undefined }, /no workspaceId/],
      [{ ...envelope, sentAt: 'now' }, /no sentAt/],
      [{ ...envelope, payload: null }, /no payload/],
    ];

    for (const [value, pattern] of cases) {
      const raw = typeof value === 'string' ? value : JSON.stringify(value);
      assert.throws(() => decodeEnvelope(raw), pattern);
    }
  });
});
