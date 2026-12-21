import type { NextMiddleware, NextRequest, NextResponse } from "next/server";

export type EditionAuthRequestContext = {
  /** undefined while loading, null when nobody is signed in, else the user id */
  userId: string | null | undefined;
};

export type EditionAuthMiddlewareHandler = (
  request: NextRequest,
  auth: EditionAuthRequestContext,
) => NextResponse | Promise<NextResponse>;

export type EditionRouteMatcherParam =
  | Array<RegExp | string>
  | RegExp
  | string
  | ((req: NextRequest) => boolean);

export type EditionRouteMatcher = (req: NextRequest) => boolean;

export type EditionMiddleware = NextMiddleware;

export type EditionAuthServerPort = {
  withAuth: (handler: EditionAuthMiddlewareHandler) => EditionMiddleware;
  createRouteMatcher: (routes: EditionRouteMatcherParam) => EditionRouteMatcher;
};
