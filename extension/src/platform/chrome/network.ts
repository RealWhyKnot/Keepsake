import type { ServerRequest } from "../../shared/server.ts";

export const exchange = async (server: string, request: ServerRequest, signal: AbortSignal): Promise<{ status: number; text: string }> => {
  const headers = new Headers();
  if (request.body !== undefined) headers.set("Content-Type", "application/json");
  if (request.authorization !== undefined) headers.set("Authorization", request.authorization);
  const response = await fetch(new URL(request.path, server), {
    method: request.method,
    headers,
    body: request.body ?? null,
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal,
  });
  return { status: response.status, text: await response.text() };
};
