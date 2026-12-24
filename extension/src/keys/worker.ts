import {
  checkNewPasswords,
  checkSecretKey,
  createVault,
  type DeviceSignIn,
  Login,
  newSecretKey,
  PasswordChange,
  readKeePass,
  Registration,
  rewrapVault,
  rotateVault,
  unlockVault,
  writeKeePass,
} from "../generated/keepsake_wasm.js";
import { isImportReport } from "../shared/models.ts";
import { callServer, OfflineError, ServerError, type ServerRequest } from "../shared/server.ts";
import { check, decode, isText, listOf, shape } from "../shared/shape.ts";
import { loadWasm } from "../shared/wasm.ts";
import { type Credentials, isJobName, type JobHandlers, jobInputs, type JobName, type JobOutputs } from "./jobs.ts";

const isAnything = (value: unknown): value is unknown => value !== undefined;
const isKeePassFile = shape({ items: listOf(isAnything), report: isImportReport });
const isHeaderVault = shape({ vaultId: isText });

const callSigned = (server: string, signIn: DeviceSignIn, request: ServerRequest): Promise<string> => {
  const body = new TextEncoder().encode(request.body ?? "");
  const authorization = signIn.authorization(request.method, request.path, body, BigInt(Date.now()));
  return callServer(server, { ...request, authorization });
};

const readHeader = async (server: string, signIn: DeviceSignIn): Promise<string | undefined> => {
  try {
    return await callSigned(server, signIn, { method: "GET", path: "/api/v1/vault" });
  } catch (error) {
    if (error instanceof ServerError && error.kind === "not-found") return undefined;
    throw error;
  }
};

const openVault = async (credentials: Credentials, signIn: DeviceSignIn, canCreateVault: boolean): Promise<{ header: string; key: Uint8Array }> => {
  const { server, serverPassword, masterPassword, secretKey } = credentials;
  const header = await readHeader(server, signIn);
  if (header !== undefined) return { header, key: unlockVault(header, masterPassword, secretKey) };
  if (!canCreateVault) throw new Error("This account doesn't have a vault on the server.");
  checkNewPasswords(serverPassword, masterPassword);
  const created = createVault(masterPassword, secretKey);
  await callSigned(server, signIn, { method: "PUT", path: "/api/v1/vault", body: created.header });
  return { header: created.header, key: created.key };
};

const signInWithMode = async (input: Credentials, canCreateVault: boolean): Promise<JobOutputs["signIn"]> => {
  const credentials = { ...input, secretKey: checkSecretKey(input.secretKey) };
  const { server, serverPassword, secretKey, deviceName } = credentials;
  const username = credentials.username.trim().toLowerCase();
  const login = new Login(username, serverPassword, secretKey, deviceName);
  const started = await callServer(server, { method: "POST", path: "/api/v1/login/start", body: login.request });
  const proof = login.finish(started);
  const finished = await callServer(server, { method: "POST", path: "/api/v1/login/finish", body: proof.request });
  const device = proof.signedIn(finished);
  try {
    const { header, key } = await openVault(credentials, device, canCreateVault);
    const { vaultId } = decode(isHeaderVault, header, "the vault header");
    const sealed = device.sealed(key, vaultId, username);
    const keyCopy = [...key];
    key.fill(0);
    return { account: { server, username, secretKey, headers: [header], signIn: sealed }, key: keyCopy };
  } catch (error) {
    await callSigned(server, device, { method: "DELETE", path: `/api/v1/devices/${device.session}` }).catch((cleanupError: unknown) => {
      console.warn("cleaning up device session failed", cleanupError);
    });
    throw error;
  } finally {
    device.free();
  }
};

const signIn = (input: Credentials): Promise<JobOutputs["signIn"]> => signInWithMode(input, false);

const register = async (invite: string, credentials: Credentials): Promise<void> => {
  const { server, username, serverPassword, secretKey } = credentials;
  const registration = new Registration(invite, username.trim(), serverPassword, secretKey);
  const started = await callServer(server, { method: "POST", path: "/api/v1/register/start", body: registration.request });
  await callServer(server, { method: "POST", path: "/api/v1/register/finish", body: registration.finish(started) });
};

const isMaybeRegistered = (error: unknown): boolean =>
  error instanceof OfflineError || (error instanceof ServerError && ["bad-invite", "username-taken"].includes(error.kind));

const signInOrThrow = async (credentials: Credentials, reason: unknown): Promise<JobOutputs["signIn"]> => {
  try {
    return await signInWithMode(credentials, true);
  } catch (error) {
    console.warn("the account doesn't exist yet", error);
    throw reason;
  }
};

const isStepReply = shape({ stepReply: isText });
const isStepProblem = shape({ stepProblem: isText });

const askStep = (step: "startPasswordChange", body: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const onMessage = (event: MessageEvent<unknown>): void => {
      const data = event.data;
      if (isStepReply(data)) {
        self.removeEventListener("message", onMessage);
        resolve(data.stepReply);
      } else if (isStepProblem(data)) {
        self.removeEventListener("message", onMessage);
        reject(new Error(data.stepProblem));
      }
    };
    self.addEventListener("message", onMessage);
    self.postMessage({ step, body });
  });

const finishPasswordProof = async (
  username: string,
  currentServerPassword: string,
  currentSecretKey: string,
  nextServerPassword: string,
  nextSecretKey: string,
  sessionId: string,
  shouldRevokeOtherDevices: boolean
): Promise<string> => {
  const change = new PasswordChange(username, currentServerPassword, currentSecretKey, nextServerPassword, nextSecretKey);
  const started = await askStep("startPasswordChange", change.request);
  return change.finish(sessionId, started, shouldRevokeOtherDevices);
};

const findUnlocked = (headers: string[], masterPassword: string, secretKey: string): { header: string; key: Uint8Array } => {
  let problem: unknown = new Error("There's no saved vault to open.");
  for (const header of headers) {
    try {
      return { header, key: unlockVault(header, masterPassword, secretKey) };
    } catch (error) {
      problem = error;
    }
  }
  throw problem;
};

const handlers: JobHandlers = {
  newSecretKey: async () => Promise.resolve(newSecretKey()),
  checkSecretKey: async (value) => Promise.resolve(checkSecretKey(value)),
  checkPasswords: async ({ serverPassword, masterPassword }) => {
    checkNewPasswords(serverPassword, masterPassword);
    return Promise.resolve(undefined);
  },
  createAccount: async ({ invite, credentials }) => {
    checkNewPasswords(credentials.serverPassword, credentials.masterPassword);
    try {
      await register(invite.trim(), credentials);
    } catch (error) {
      if (!isMaybeRegistered(error)) throw error;
      return signInOrThrow(credentials, error);
    }
    return signInWithMode(credentials, true);
  },
  signIn,
  unlock: async ({ headers, masterPassword, secretKey }) => {
    const { header, key } = findUnlocked(headers, masterPassword, secretKey);
    const keyCopy = [...key];
    key.fill(0);
    return Promise.resolve({ header, key: keyCopy });
  },
  changeMasterPassword: async ({ headers, oldPassword, newPassword, secretKey }) => {
    const { header, key } = findUnlocked(headers, oldPassword, secretKey);
    key.fill(0);
    return Promise.resolve(rewrapVault(header, oldPassword, newPassword, secretKey));
  },
  changeServerPassword: async ({ username, currentServerPassword, nextServerPassword, secretKey, sessionId, revokeOtherDevices }) =>
    finishPasswordProof(username, currentServerPassword, secretKey, nextServerPassword, secretKey, sessionId, revokeOtherDevices),
  rotateVault: async ({
    username,
    headers,
    contents,
    currentSecretKey,
    currentMasterPassword,
    currentServerPassword,
    newMasterPassword,
    newSecretKey,
    nextServerPassword,
    sessionId,
  }) => {
    const { key: currentKey } = findUnlocked(headers, currentMasterPassword, currentSecretKey);
    currentKey.fill(0);
    checkNewPasswords(nextServerPassword, newMasterPassword);
    const passwordChange = await finishPasswordProof(
      username,
      currentServerPassword,
      currentSecretKey,
      nextServerPassword,
      newSecretKey,
      sessionId,
      true
    );
    const rotated = rotateVault(contents, newMasterPassword, newSecretKey);
    const keyCopy = [...rotated.key];
    rotated.key.fill(0);
    return {
      header: rotated.header,
      key: keyCopy,
      pushes: rotated.pushes,
      cached: rotated.cached,
      passwordChange,
    };
  },
  readKeePass: async ({ file, password }) => {
    const parsed: unknown = JSON.parse(readKeePass(file, password, BigInt(Date.now())));
    const { items, report } = check(isKeePassFile, parsed, "the KeePass file");
    return Promise.resolve({ items: JSON.stringify(items), report });
  },
  writeKeePass: async ({ contents, password }) => Promise.resolve(Uint8Array.from(writeKeePass(contents, password))),
};

const isJob = shape({ name: isText });

const runJob = async <Name extends JobName>(name: Name, message: object): Promise<JobOutputs[Name]> => {
  const input = check(jobInputs[name], "input" in message ? message.input : undefined, `the ${name} job`);
  await loadWasm();
  return handlers[name](input);
};

self.addEventListener("message", (event: MessageEvent<unknown>) => {
  const message = event.data;
  if (!isJob(message) || !isJobName(message.name)) return;
  runJob(message.name, message).then(
    (output) => {
      self.postMessage({ output });
    },
    (error: unknown) => {
      self.postMessage({ problem: error instanceof Error ? error.message : String(error) });
    }
  );
});
