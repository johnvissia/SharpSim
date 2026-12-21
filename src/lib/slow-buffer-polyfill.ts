import { Buffer } from 'buffer';

// Polyfill SlowBuffer before importing firebase-admin (whose transitive `jwa` /
// `buffer-equal-constant-time` dependency reads `buffer.SlowBuffer.prototype`,
// which was removed in Node 25).
const nodeBuffer = require('buffer');
if (typeof nodeBuffer.SlowBuffer === 'undefined') {
  nodeBuffer.SlowBuffer = nodeBuffer.Buffer || Buffer;
}
if (typeof (Buffer as any).SlowBuffer === 'undefined') {
  (Buffer as any).SlowBuffer = Buffer;
}
if (
  typeof globalThis !== 'undefined' &&
  (globalThis as any).Buffer &&
  typeof (globalThis as any).Buffer.SlowBuffer === 'undefined'
) {
  (globalThis as any).Buffer.SlowBuffer = (globalThis as any).Buffer;
}
