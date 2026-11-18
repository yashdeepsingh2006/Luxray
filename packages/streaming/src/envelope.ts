import type { StreamEnvelope, StreamKind } from '@luxray/shared';
import { StreamProtocolError } from './errors.js';

const KINDS: readonly StreamKind[] = ['task', 'report', 'event', 'result'];

export function encodeEnvelope<T>(envelope: StreamEnvelope<T>): string {
  return JSON.stringify(envelope);
}

/**
 * Parses one record.
 *
 * A malformed record is a protocol error, never a partially usable message:
 * acting on half an offer would be worse than dropping it, because the durable
 * offer stays in the task row and is replayed on the next connection.
 */
export function decodeEnvelope<T>(raw: string, expected?: StreamKind): StreamEnvelope<T> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new StreamProtocolError(`Record is not JSON: ${(error as Error).message}`);
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new StreamProtocolError('Record is not an object.');
  }

  const record = parsed as Record<string, unknown>;
  if (record['envelope'] !== 1) {
    throw new StreamProtocolError(`Unsupported envelope version: ${String(record['envelope'])}.`);
  }

  const kind = record['kind'];
  if (typeof kind !== 'string' || !KINDS.includes(kind as StreamKind)) {
    throw new StreamProtocolError(`Unknown stream kind: ${String(kind)}.`);
  }
  if (expected !== undefined && kind !== expected) {
    throw new StreamProtocolError(`Expected a ${expected} record, got ${kind}.`);
  }

  const agentId = record['agentId'];
  // Results and lifecycle events may concern an unassigned task, so only the
  // two directional streams require a producer identity.
  if (typeof agentId !== 'string') {
    throw new StreamProtocolError('Envelope has no agentId.');
  }
  if ((kind === 'task' || kind === 'report') && agentId.length === 0) {
    throw new StreamProtocolError('Envelope has no agentId.');
  }

  const workspaceId = record['workspaceId'];
  if (typeof workspaceId !== 'string' || workspaceId.length === 0) {
    throw new StreamProtocolError('Envelope has no workspaceId.');
  }

  const sentAt = record['sentAt'];
  if (typeof sentAt !== 'number' || !Number.isFinite(sentAt)) {
    throw new StreamProtocolError('Envelope has no sentAt.');
  }

  const payload = record['payload'];
  if (payload === null || typeof payload !== 'object') {
    throw new StreamProtocolError('Envelope has no payload.');
  }

  return {
    envelope: 1,
    kind: kind as StreamKind,
    agentId,
    workspaceId,
    sentAt,
    payload: payload as T,
  };
}
