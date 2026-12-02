import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { searchWords } from '@eats/shared';

describe('searchWords', () => {
  it('trims, so a trailing space changes nothing', () => {
    assert.deepEqual(searchWords('Lin '), ['Lin']);
    assert.deepEqual(searchWords('  sia vani  '), ['sia', 'vani']);
  });

  it('splits on any run of space', () => {
    assert.deepEqual(searchWords('socker \t  sia'), ['socker', 'sia']);
  });

  it('has nothing to find in nothing', () => {
    assert.deepEqual(searchWords('   '), []);
  });

  it('asks for a word once, whatever its case', () => {
    assert.deepEqual(searchWords('glass Glass utan'), ['glass', 'utan']);
  });

  it('stops at a handful of words', () => {
    assert.equal(searchWords('a b c d e f g h').length, 6);
  });
});
