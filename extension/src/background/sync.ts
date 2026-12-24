import { isCachedItem, type SyncStatus } from "../shared/models.ts";
import { callServer, OfflineError, ServerError, type ServerRequest } from "../shared/server.ts";
import { decode, isCount, isText, listOf, shape } from "../shared/shape.ts";
import { findSession, isCurrentSession, reloadSession, type Session } from "./session.ts";
import { syncSharedVaults } from "./shared.ts";
import * as storage from "./storage.ts";

const MOST_PAGES = 1_000;
const MOST_ROUNDS = 300;
const PASSING_TROUBLES = ["too-many", "timed-out", "server-error", "unreadable"];

const isPagePosition = shape({ latestSeq: isCount, headerRev: isCount });
const isPushAnswer = shape({ accepted: listOf(isText) });
const isHeaderIdentity = shape({ rev: isCount, vaultId: isText });

const SETTLED: SyncStatus = { sync: "idle", problem: "" };

let running: Promise<void> | undefined;
let isWanted = false;

export const callSigned = (session: Session, request: Omit<ServerRequest, "authorization">): Promise<string> => {
  const body = new TextEncoder().encode(request.body ?? "");
  const authorization = session.signIn.authorization(request.method, request.path, body, BigInt(Date.now()));
  return callServer(session.account.server, { ...request, authorization, signal: session.abort.signal });
};

const adoptNewerHeader = async (session: Session, headerRev: number): Promise<void> => {
  const known = session.account.headers.map((header) => decode(isHeaderIdentity, header, "the vault header"));
  if (known.some((header) => header.rev >= headerRev)) return;
  const text = await callSigned(session, { method: "GET", path: "/api/v1/vault" });
  if (!isCurrentSession(session)) return;
  const header = decode(isHeaderIdentity, text, "the vault header");
  if (known.some((old) => old.vaultId !== header.vaultId)) throw new ServerError("swapped", "The server sent a different vault. Sync has stopped.");
  if (header.rev < headerRev) throw new ServerError("rolled-back", "The server sent an older vault header. Sync has stopped.");
  session.vault.adoptHeader(text);
  session.account = { ...session.account, headers: [text, ...session.account.headers.slice(-1)] };
  const stateTag = session.vault.stateTag(session.account.server, session.account.username);
  await storage.writeAccount(session.account, stateTag);
};

const pull = async (session: Session): Promise<void> => {
  for (let pages = 0; pages < MOST_PAGES; pages += 1) {
    if (!isCurrentSession(session)) return;
    const page = await callSigned(session, { method: "GET", path: `/api/v1/vault/items?cursor=${session.vault.cursor}` });
    if (!isCurrentSession(session)) return;
    const position = decode(isPagePosition, page, "the server's changes");
    const changed = decode(listOf(isCachedItem), session.vault.applyPage(page), "the changed items");
    const cursor = Number(session.vault.cursor);
    const stateTag = session.vault.stateTag(session.account.server, session.account.username);
    await storage.writeItems(changed, cursor, stateTag);
    if (cursor >= position.latestSeq) {
      await adoptNewerHeader(session, position.headerRev);
      return;
    }
    if (changed.length === 0) break;
  }
  throw new ServerError("stuck", "The server is holding back changes. Sync has stopped.");
};

const push = async (session: Session): Promise<boolean> => {
  if (!isCurrentSession(session)) return false;
  const request = session.vault.pushes();
  if (request === undefined) return false;
  const reply = await callSigned(session, { method: "PUT", path: "/api/v1/vault/items", body: request });
  if (!isCurrentSession(session)) return false;
  const { accepted } = decode(isPushAnswer, reply, "the server's answer");
  const changed = session.vault.accepted(request, JSON.stringify(accepted));
  await storage.writeItems(decode(listOf(isCachedItem), changed, "the changed items"));
  return true;
};

const syncOnce = async (session: Session): Promise<void> => {
  for (let round = 0; round < MOST_ROUNDS; round += 1) {
    await pull(session);
    if (!isCurrentSession(session)) return;
    if (!(await push(session))) {
      await syncSharedVaults(session);
      return;
    }
  }
  throw new ServerError("stuck", "The server keeps refusing changes. Sync has stopped.");
};

const statusAfter = (error: unknown): SyncStatus => {
  if (error instanceof OfflineError) return { sync: "offline", problem: "" };
  const problem = error instanceof Error ? error.message : String(error);
  const isPassing = error instanceof ServerError && PASSING_TROUBLES.includes(error.kind);
  return { sync: isPassing ? "offline" : "stopped", problem };
};

const run = async (): Promise<void> => {
  const session = await findSession();
  if (session === undefined) return;
  let status = SETTLED;
  try {
    await syncOnce(session);
  } catch (error) {
    if (!isCurrentSession(session)) return;
    status = statusAfter(error);
    if (status.sync === "stopped") {
      console.warn("sync stopped", error);
      reloadSession();
    }
  }
  if (!isCurrentSession(session) && status.sync !== "stopped") return;
  await storage.writeSyncStatus(status);
};

const runWhileWanted = async (): Promise<void> => {
  try {
    while (isWanted) {
      isWanted = false;
      await run();
    }
  } finally {
    running = undefined;
  }
};

export const syncNow = (): Promise<void> => {
  isWanted = true;
  running ??= runWhileWanted();
  return running;
};

export const syncSoon = (): void => {
  void syncNow().catch((error: unknown) => {
    console.warn("sync failed", error);
  });
};

export const waitForSyncIdle = async (): Promise<void> => {
  isWanted = false;
  if (running !== undefined) await running;
};
