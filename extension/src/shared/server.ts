import { exchange } from "#platform/network";
import { decode, isCount, isText, shape } from "./shape.ts";

const TIMEOUT_MS = 30_000;
const isProblem = shape({ type: isText, detail: isText, status: isCount });

export class ServerError extends Error {
  override name = "ServerError";
  readonly kind: string;

  constructor(kind: string, detail: string) {
    super(detail);
    this.kind = kind;
  }
}

export class OfflineError extends Error {
  override name = "OfflineError";
}

export type ServerRequest = {
  method: "GET" | "PUT" | "POST" | "DELETE";
  path: string;
  body?: string;
  authorization?: string;
  signal?: AbortSignal;
};

const readProblem = (text: string, status: number): ServerError => {
  try {
    const problem = decode(isProblem, text, "the server's error");
    return new ServerError(problem.type.replace("urn:keepsake:", ""), problem.detail);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return new ServerError("unreadable", `The server answered with error ${status}. Check its address.`);
  }
};

export const callServer = async (server: string, request: ServerRequest): Promise<string> => {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = request.signal === undefined ? timeout : AbortSignal.any([timeout, request.signal]);
  let response: { status: number; text: string };
  try {
    response = await exchange(server, request, signal);
  } catch (error) {
    throw new OfflineError("Can't reach the server.", { cause: error });
  }
  if (response.status < 200 || response.status >= 300) throw readProblem(response.text, response.status);
  return response.text;
};

export const normalizeServer = (address: string): string => {
  const trimmed = address.trim();
  const withScheme = trimmed.includes("://") ? trimmed : `https://${trimmed}`;
  if (!URL.canParse(withScheme)) throw new Error("That server address isn't valid.");
  const url = new URL(withScheme);
  if (url.username !== "" || url.password !== "") throw new Error("Remove any username or password from the server address.");
  const isLocal = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLocal)) throw new Error("The server address must start with https://.");
  return url.origin;
};
