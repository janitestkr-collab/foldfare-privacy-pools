import { Buffer } from 'buffer';
import process from 'process';

const scope = globalThis as Record<string, unknown>;
if (typeof scope.Buffer === 'undefined') {
  scope.Buffer = Buffer;
}
if (typeof scope.process === 'undefined') {
  scope.process = process;
}
if (typeof scope.global === 'undefined') {
  scope.global = globalThis;
}
