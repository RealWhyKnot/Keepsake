import init from "../generated/keepsake_wasm.js";

let ready: Promise<unknown> | undefined;

export const loadWasm = async (): Promise<void> => {
  ready ??= init({ module_or_path: new URL("keepsake.wasm", self.location.href) });
  await ready;
};
