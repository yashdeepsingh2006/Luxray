import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Frontier } from '../dist/index.js';

describe('Frontier', () => {
  it('visits breadth-first, so closest pages come out first', () => {
    const frontier = new Frontier('https://example.com/', 2);
    frontier.enqueue('https://example.com/a', 1);
    frontier.enqueue('https://example.com/b', 1);
    frontier.enqueue('https://example.com/a/deep', 2);

    const order = [];
    for (let entry = frontier.next(); entry !== null; entry = frontier.next()) {
      order.push(entry.url);
    }

    assert.deepEqual(order, [
      'https://example.com/',
      'https://example.com/a',
      'https://example.com/b',
      'https://example.com/a/deep',
    ]);
  });

  it('never schedules the same URL twice', () => {
    const frontier = new Frontier('https://example.com/', 3);

    assert.equal(frontier.enqueue('https://example.com/a', 1), true);
    assert.equal(frontier.enqueue('https://example.com/a', 1), false);
    assert.equal(frontier.enqueue('https://example.com/a', 2), false);
    assert.equal(frontier.scheduled, 2);
  });

  it('does not schedule pages beyond the depth limit', () => {
    const frontier = new Frontier('https://example.com/', 1);

    assert.equal(frontier.enqueue('https://example.com/one', 1), true);
    assert.equal(frontier.enqueue('https://example.com/two', 2), false);
    assert.equal(frontier.size, 2);
  });

  it('reports the remaining queue separately from everything scheduled', () => {
    const frontier = new Frontier('https://example.com/', 2);
    frontier.enqueue('https://example.com/a', 1);

    frontier.next();
    assert.equal(frontier.size, 1);
    assert.equal(frontier.scheduled, 2);
  });

  it('returns null once the queue is drained', () => {
    const frontier = new Frontier('https://example.com/', 0);

    assert.equal(frontier.next()?.url, 'https://example.com/');
    assert.equal(frontier.next(), null);
  });
});
