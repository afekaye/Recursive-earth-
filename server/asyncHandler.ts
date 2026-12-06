import type { NextFunction, Request, RequestHandler, Response } from 'express';

/** Forward both synchronous throws and rejected promises to Express 4 error middleware. */
export function asyncHandler<T extends Request = Request>(
  handler: (req: T, res: Response, next: NextFunction) => Promise<unknown>
): RequestHandler {
  return (req, res, next) => {
    void Promise.resolve().then(() => handler(req as T, res, next)).catch(next);
  };
}
