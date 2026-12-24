import { base64UrlToBytes, bytesToBase64Url } from "../shared/bytes.ts";
import { isFlag, isText, shape } from "../shared/shape.ts";

const REQUEST_EVENT = "keepsake-webauthn-req";
const RESPONSE_EVENT = "keepsake-webauthn-res";
const REQUEST_TIMEOUT_MS = 120_000;
const ES256_ALG = -7;

const isInteger = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value);

const isFallbackReply = shape({ requestId: isText, isFallback: isFlag });
const isCancelledReply = shape({ requestId: isText, isCancelled: isFlag });
const isErrorReply = shape({ requestId: isText, errorName: isText, message: isText });
const isCreateReply = shape({
  requestId: isText,
  kind: (value: unknown): value is "create" => value === "create",
  credentialId: isText,
  clientDataJson: isText,
  attestationObject: isText,
  authenticatorData: isText,
  publicKeySpki: isText,
  publicKeyAlgorithm: isInteger,
});
const isGetReply = shape({
  requestId: isText,
  kind: (value: unknown): value is "get" => value === "get",
  credentialId: isText,
  clientDataJson: isText,
  authenticatorData: isText,
  signature: isText,
  userHandle: isText,
});

const toBytes = (source: BufferSource): Uint8Array =>
  source instanceof ArrayBuffer ? new Uint8Array(source) : new Uint8Array(source.buffer, source.byteOffset, source.byteLength);

const randomRequestId = (): string => {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
};

const sendToBridge = (payload: object, signal: AbortSignal | undefined): Promise<unknown> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(new DOMException("The operation was aborted.", "AbortError"));
      return;
    }
    const requestId = randomRequestId();
    const cleanup = (): void => {
      window.removeEventListener(RESPONSE_EVENT, onResponse);
      window.clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = (): void => {
      cleanup();
      reject(new DOMException("The operation was aborted.", "AbortError"));
    };
    const onResponse = (event: Event): void => {
      if (!(event instanceof CustomEvent)) return;
      const detail: unknown = event.detail;
      if (typeof detail !== "object" || detail === null || !("requestId" in detail) || detail.requestId !== requestId) return;
      cleanup();
      resolve(detail);
    };
    const timer = window.setTimeout(() => {
      cleanup();
      resolve({ requestId, isFallback: true });
    }, REQUEST_TIMEOUT_MS);
    window.addEventListener(RESPONSE_EVENT, onResponse);
    signal?.addEventListener("abort", onAbort, { once: true });
    window.dispatchEvent(new CustomEvent(REQUEST_EVENT, { detail: { ...payload, requestId } }));
  });

const buildCreatedCredential = (reply: {
  credentialId: string;
  clientDataJson: string;
  attestationObject: string;
  authenticatorData: string;
  publicKeySpki: string;
  publicKeyAlgorithm: number;
}): Credential => {
  const rawId = base64UrlToBytes(reply.credentialId).buffer;
  const clientDataJSON = base64UrlToBytes(reply.clientDataJson).buffer;
  const attestationObject = base64UrlToBytes(reply.attestationObject).buffer;
  const authData = base64UrlToBytes(reply.authenticatorData).buffer;
  const spki = base64UrlToBytes(reply.publicKeySpki).buffer;
  const response = {
    clientDataJSON,
    attestationObject,
    getTransports: (): string[] => ["internal", "hybrid"],
    getAuthenticatorData: (): ArrayBuffer => authData.slice(0),
    getPublicKey: (): ArrayBuffer => spki.slice(0),
    getPublicKeyAlgorithm: (): number => reply.publicKeyAlgorithm,
  };
  const credential = {
    id: reply.credentialId,
    rawId,
    type: "public-key",
    authenticatorAttachment: "platform",
    response,
    getClientExtensionResults: (): AuthenticationExtensionsClientOutputs => ({}),
    toJSON: (): object => ({
      id: reply.credentialId,
      rawId: reply.credentialId,
      type: "public-key",
      authenticatorAttachment: "platform",
      clientExtensionResults: {},
      response: {
        clientDataJSON: reply.clientDataJson,
        attestationObject: reply.attestationObject,
        transports: ["internal", "hybrid"],
        authenticatorData: reply.authenticatorData,
        publicKey: reply.publicKeySpki,
        publicKeyAlgorithm: reply.publicKeyAlgorithm,
      },
    }),
  };
  return credential;
};

const buildAssertedCredential = (reply: {
  credentialId: string;
  clientDataJson: string;
  authenticatorData: string;
  signature: string;
  userHandle: string;
}): Credential => {
  const rawId = base64UrlToBytes(reply.credentialId).buffer;
  const clientDataJSON = base64UrlToBytes(reply.clientDataJson).buffer;
  const authenticatorData = base64UrlToBytes(reply.authenticatorData).buffer;
  const signature = base64UrlToBytes(reply.signature).buffer;
  const userHandleBytes = reply.userHandle === "" ? null : base64UrlToBytes(reply.userHandle).buffer;
  const response = {
    clientDataJSON,
    authenticatorData,
    signature,
    userHandle: userHandleBytes,
  };
  const credential = {
    id: reply.credentialId,
    rawId,
    type: "public-key",
    authenticatorAttachment: "platform",
    response,
    getClientExtensionResults: (): AuthenticationExtensionsClientOutputs => ({}),
    toJSON: (): object => ({
      id: reply.credentialId,
      rawId: reply.credentialId,
      type: "public-key",
      authenticatorAttachment: "platform",
      clientExtensionResults: {},
      response: {
        clientDataJSON: reply.clientDataJson,
        authenticatorData: reply.authenticatorData,
        signature: reply.signature,
        ...(reply.userHandle === "" ? {} : { userHandle: reply.userHandle }),
      },
    }),
  };
  return credential;
};

if (window.top === window && typeof navigator.credentials !== "undefined") {
  const container = navigator.credentials;
  const nativeCreate = container.create.bind(container);
  const nativeGet = container.get.bind(container);

  const supportsEs256 = (params: PublicKeyCredentialParameters[]): boolean => params.length === 0 || params.some((item) => item.alg === ES256_ALG);

  const interceptCreate = async (options?: CredentialCreationOptions): Promise<Credential | null> => {
    const pk = options?.publicKey;
    if (pk === undefined || !supportsEs256(pk.pubKeyCredParams)) return nativeCreate(options);
    const excludeIds = (pk.excludeCredentials ?? []).map((item) => bytesToBase64Url(toBytes(item.id)));
    const detail = await sendToBridge(
      {
        kind: "create",
        rpId: pk.rp.id ?? null,
        rpName: pk.rp.name,
        userHandle: bytesToBase64Url(toBytes(pk.user.id)),
        userName: pk.user.name,
        userDisplayName: pk.user.displayName,
        challenge: bytesToBase64Url(toBytes(pk.challenge)),
        excludeIds,
      },
      options?.signal
    );
    if (isFallbackReply(detail) && detail.isFallback) return nativeCreate(options);
    if (isCancelledReply(detail) && detail.isCancelled) {
      throw new DOMException("The operation either timed out or was not allowed.", "NotAllowedError");
    }
    if (isErrorReply(detail)) throw new DOMException(detail.message, detail.errorName);
    if (isCreateReply(detail)) return buildCreatedCredential(detail);
    return nativeCreate(options);
  };

  const interceptGet = async (options?: CredentialRequestOptions): Promise<Credential | null> => {
    const pk = options?.publicKey;
    if (pk === undefined) return nativeGet(options);
    const allowIds = (pk.allowCredentials ?? []).map((item) => bytesToBase64Url(toBytes(item.id)));
    const detail = await sendToBridge(
      {
        kind: "get",
        rpId: pk.rpId ?? null,
        challenge: bytesToBase64Url(toBytes(pk.challenge)),
        allowIds,
        isConditional: options?.mediation === "conditional",
      },
      options?.signal
    );
    if (isFallbackReply(detail) && detail.isFallback) return nativeGet(options);
    if (isCancelledReply(detail) && detail.isCancelled) {
      throw new DOMException("The operation either timed out or was not allowed.", "NotAllowedError");
    }
    if (isErrorReply(detail)) throw new DOMException(detail.message, detail.errorName);
    if (isGetReply(detail)) return buildAssertedCredential(detail);
    return nativeGet(options);
  };

  Object.defineProperty(container, "create", { value: interceptCreate, configurable: true, writable: true });
  Object.defineProperty(container, "get", { value: interceptGet, configurable: true, writable: true });
}
