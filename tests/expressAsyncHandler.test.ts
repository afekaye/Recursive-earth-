import assert from 'node:assert/strict';
import test from 'node:test';
import type { Request, Response, NextFunction } from 'express';
import { asyncHandler } from '../server/asyncHandler.ts';

test('asyncHandler forwards rejected promises to Express next(error)', async () => {
  const expected = new Error('persistence unavailable');
  const forwarded = new Promise<unknown>((resolve) => {
    const handler = asyncHandler(async () => { throw expected; });
    handler({} as Request, {} as Response, ((error?: unknown) => resolve(error)) as NextFunction);
  });
  assert.equal(await forwarded, expected);
});

test('asyncHandler forwards synchronous throws to Express next(error)', async () => {
  const expected = new Error('synchronous failure');
  const forwarded = new Promise<unknown>((resolve) => {
    const handler = asyncHandler((() => { throw expected; }) as () => Promise<unknown>);
    handler({} as Request, {} as Response, ((error?: unknown) => resolve(error)) as NextFunction);
  });
  assert.equal(await forwarded, expected);
});
