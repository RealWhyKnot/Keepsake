import { isAccount, isImportReport } from "../shared/models.ts";
import { type Guard, type Guarded, isCount, isFlag, isNothing, isText, listOf, shape } from "../shared/shape.ts";

const isBytes: Guard<Uint8Array<ArrayBuffer>> = (value): value is Uint8Array<ArrayBuffer> => value instanceof Uint8Array;

const isCredentials = shape({
  server: isText,
  username: isText,
  serverPassword: isText,
  masterPassword: isText,
  secretKey: isText,
  deviceName: isText,
});
export type Credentials = Guarded<typeof isCredentials>;

const isOpened = shape({ account: isAccount, key: listOf(isCount) });

const inputGuards = {
  newSecretKey: isNothing,
  checkSecretKey: isText,
  checkPasswords: shape({ serverPassword: isText, masterPassword: isText }),
  createAccount: shape({ invite: isText, credentials: isCredentials }),
  signIn: isCredentials,
  unlock: shape({ headers: listOf(isText), masterPassword: isText, secretKey: isText }),
  changeMasterPassword: shape({ headers: listOf(isText), oldPassword: isText, newPassword: isText, secretKey: isText }),
  changeServerPassword: shape({
    username: isText,
    currentServerPassword: isText,
    nextServerPassword: isText,
    secretKey: isText,
    sessionId: isText,
    revokeOtherDevices: isFlag,
  }),
  rotateVault: shape({
    username: isText,
    headers: listOf(isText),
    contents: isText,
    currentSecretKey: isText,
    currentMasterPassword: isText,
    currentServerPassword: isText,
    newMasterPassword: isText,
    newSecretKey: isText,
    nextServerPassword: isText,
    sessionId: isText,
  }),
  readKeePass: shape({ file: isBytes, password: isText }),
  writeKeePass: shape({ contents: isText, password: isText }),
};

export type JobName = keyof typeof inputGuards;
export type JobInputs = { [Name in JobName]: Guarded<(typeof inputGuards)[Name]> };

const outputGuards = {
  newSecretKey: isText,
  checkSecretKey: isText,
  checkPasswords: isNothing,
  createAccount: isOpened,
  signIn: isOpened,
  unlock: shape({ header: isText, key: listOf(isCount) }),
  changeMasterPassword: isText,
  changeServerPassword: isText,
  rotateVault: shape({
    header: isText,
    key: listOf(isCount),
    pushes: isText,
    cached: isText,
    passwordChange: isText,
  }),
  readKeePass: shape({ items: isText, report: isImportReport }),
  writeKeePass: isBytes,
} satisfies Record<JobName, Guard<unknown>>;

export type JobOutputs = { [Name in JobName]: Guarded<(typeof outputGuards)[Name]> };
export type JobHandlers = { [Name in JobName]: (input: JobInputs[Name]) => Promise<JobOutputs[Name]> };

export const jobInputs: { [Name in JobName]: Guard<JobInputs[Name]> } = inputGuards;
export const jobOutputs: { [Name in JobName]: Guard<JobOutputs[Name]> } = outputGuards;

export const isJobName = (value: unknown): value is JobName => isText(value) && Object.hasOwn(inputGuards, value);
