/**
 * The socket id a browser sends in the `X-Socket-Id` header so that a REST
 * write's broadcast can leave out the tab that made it. Undefined when the
 * header is absent or empty (nobody is excluded).
 */
export function socketIdFrom(request: { headers?: Record<string, unknown> }): string | undefined {
  const socketId = request.headers?.["x-socket-id"];
  return typeof socketId === "string" && socketId ? socketId : undefined;
}
