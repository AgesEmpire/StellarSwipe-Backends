import { randomUUID } from 'crypto';
import { isUUID } from 'class-validator';
import { NextFunction, Request, Response } from 'express';
import { REQUEST_ID_HEADER, runWithRequestId } from '../correlation/request-id';

/**
 * Gives every request an `X-Request-ID` (#1728). A client-supplied UUID is kept;
 * a missing or malformed ID is replaced with a generated one. The ID is echoed
 * in the response and available to the logger while the request is handled.
 *
 * Must be registered before any other middleware so that requests rejected
 * early (CORS, body parsing, header checks) carry an ID too.
 */
export function requestIdMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const incoming = req.headers[REQUEST_ID_HEADER];
  const requestId = isUUID(incoming) ? (incoming as string) : randomUUID();

  req.headers[REQUEST_ID_HEADER] = requestId;
  res.setHeader('X-Request-ID', requestId);
  runWithRequestId(requestId, next);
}
