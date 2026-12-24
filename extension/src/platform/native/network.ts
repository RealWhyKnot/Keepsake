import type { ServerRequest } from "../../shared/server.ts";
import { check, isCount, isText, shape } from "../../shared/shape.ts";
import { askHost } from "./channel.ts";

const isResponse = shape({ status: isCount, text: isText });

export const exchange = async (server: string, request: ServerRequest, signal: AbortSignal): Promise<{ status: number; text: string }> => {
  const { method, path, authorization, body } = request;
  const response = await askHost({ action: "request", server, method, path, authorization, body }, signal);
  return check(isResponse, response, "the server response");
};
