import { sendRequest, writeClipboard } from "#platform/page";
import { type Answers, answers, type RequestName, type Requests } from "../shared/messages.ts";
import { check, isText, shape } from "../shared/shape.ts";
import { iconButton, markDone, tell } from "./dom.ts";
import type { IconName } from "./icons.ts";

const isProblem = shape({ problem: isText });

export const ask = async <Name extends RequestName>(
  name: Name,
  ...[request]: Requests[Name] extends undefined ? [] : [Requests[Name]]
): Promise<Answers[Name]> => {
  const reply = await sendRequest(name, request);
  if (isProblem(reply)) throw new Error(reply.problem);
  const value = typeof reply === "object" && reply !== null && "value" in reply ? reply.value : undefined;
  return check(answers[name], value, "the vault's answer");
};

export const copy = async (text: string, label: string): Promise<void> => {
  await writeClipboard(text);
  tell(`${label} copied`);
};

export const copyButton = (label: string, read: () => Promise<string> | string, glyph: IconName = "copy"): HTMLButtonElement => {
  const button = iconButton(glyph, `Copy ${label}`, async () => {
    const text = await read();
    if (!button.isConnected || button.closest("[inert]")) return;
    await writeClipboard(text);
    markDone(button, glyph);
  });
  return button;
};
