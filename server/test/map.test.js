import { test } from 'node:test';
import assert from 'node:assert/strict';
import { paystackKeyProblem, withTileKey } from '../src/config.js';

test('the tile key is added to the tile URL', () => {
  const url = 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png';
  assert.equal(withTileKey(url, undefined), url);
  assert.equal(withTileKey(url, ''), url);
  assert.equal(withTileKey(url, 'abc 123'), `${url}?key=abc%20123`);
  assert.equal(withTileKey('https://tiles.example.com/{z}/{x}/{y}.png?style=dark', 'k'), 'https://tiles.example.com/{z}/{x}/{y}.png?style=dark&key=k');
});

test('badly pasted Paystack keys are explained', () => {
  assert.equal(paystackKeyProblem('sk_test_abc123'), null);
  assert.equal(paystackKeyProblem(''), null);
  assert.match(paystackKeyProblem('pk_test_abc123'), /public key/);
  assert.match(paystackKeyProblem('abc123'), /should start with sk_test_/);
  assert.match(paystackKeyProblem('sk_test_abc 123'), /spaces/);
  assert.match(paystackKeyProblem('sk_test_abc123#x'), /characters/);
});
