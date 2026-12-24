import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeNodeImage } from '../src/io/normalizeNodeImage.ts';

test('preserves an asset-backed Iconify image reference', () => {
  assert.deepEqual(normalizeNodeImage({
    src: 'asset:a_abc_12', assetId: 'a_abc_12', fit: 'contain',
    alt: 'AWS Bedrock', naturalW: 24, naturalH: 24,
  }), {
    src: 'asset:a_abc_12', assetId: 'a_abc_12', fit: 'contain',
    alt: 'AWS Bedrock', naturalW: 24, naturalH: 24,
  });
});

test('preserves inline Iconify data URLs and rejects invalid image records', () => {
  const src = 'data:image/svg+xml;charset=utf-8,%3Csvg%3E%3C/svg%3E';
  assert.deepEqual(normalizeNodeImage({ src, fit: 'cover', alt: 'Icon' }), { src, fit: 'cover', alt: 'Icon' });
  assert.equal(normalizeNodeImage({ fit: 'contain' }), undefined);
  assert.equal(normalizeNodeImage('asset:a_abc_12'), undefined);
});