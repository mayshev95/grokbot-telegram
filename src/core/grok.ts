import type { Config } from "./config.js";
import type { WakeEvent } from "./types.js";
import { truncateText } from "./text.js";

import { mayHaveBeenReceived } from "./http.js";

export interface ForwardResult {
  ok: boolean;
  status: number;
  reason: string;
  /**
   * True when the routine may have taken the wake anyway (timeout, reset, a
   * gateway error). Never retry, never tell the person it failed.
   */
  ambiguous: boolean;
}

/** Gateway answers where the origin may already have the request: bad gateway, gateway timeout, CDN origin errors. */
const AMBIGUOUS_STATUSES = new Set([502, 504, 520, 524]);

/** Appended to message.text when the wake body had to shrink to fit the byte cap. */
export const TEXT_TRUNCATED_MARK = "\n\n[truncated]";

const utf8 = new TextEncoder();

export function wakeBodyBytes(body: string): number {
  return utf8.encode(body).byteLength;
}

/**
 * JSON with `<`, `>`, and `&` escaped. It parses to the same value, but user
 * text can no longer contain a literal `</webhook_event>` that closes the
 * block the assistant sees the payload in.
 *
 * Service fields (`reply` first) come before user content so a mid-body cut of
 * the `<webhook_event>` block still leaves a usable reply address and token.
 */
export function encodeWakeBody(payload: WakeEvent): string {
  const ordered: WakeEvent = {
    schema_version: payload.schema_version,
    reply: payload.reply,
    idempotency_key: payload.idempotency_key,
    update_id: payload.update_id,
    timestamp: payload.timestamp,
    edited: payload.edited,
    addressed_how: payload.addressed_how,
    command: payload.command,
    chat: payload.chat,
    from: payload.from,
    message: payload.message,
    short_term: payload.short_term,
    untrusted_content_notice: payload.untrusted_content_notice,
  };
  return JSON.stringify(ordered)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026");
}

/**
 * If the encoded wake exceeds `maxBytes`, shrink only `message.text` and mark
 * the cut. `reply` and other service fields stay intact. When even a bare
 * `[truncated]` marker cannot fit (huge `short_term`), text is cleared.
 */
export function fitWakePayload(payload: WakeEvent, maxBytes: number): WakeEvent {
  if (maxBytes <= 0) return payload;
  if (wakeBodyBytes(encodeWakeBody(payload)) <= maxBytes) return payload;

  const original = payload.message.text;
  const mark = TEXT_TRUNCATED_MARK;
  let low = 0;
  let high = original.length;
  let bestText: string | null = null;

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const head = truncateText(original, mid);
    const text = mid >= original.length
      ? original
      : head.length === 0
        ? mark.trimStart()
        : `${head}${mark}`;
    const candidate: WakeEvent = {
      ...payload,
      message: { ...payload.message, text },
    };
    if (wakeBodyBytes(encodeWakeBody(candidate)) <= maxBytes) {
      bestText = text;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  return {
    ...payload,
    message: { ...payload.message, text: bestText ?? "" },
  };
}

export async function forwardToGrok(
  config: Pick<Config, "grokWebhookUrl" | "grokWebhookSenderKey" | "allowInsecureWebhook" | "maxWakeBodyBytes">,
  payload: WakeEvent,
  fetchImpl: typeof fetch,
): Promise<ForwardResult> {
  if (!config.grokWebhookUrl || !config.grokWebhookSenderKey) {
    return { ok: false, status: 0, reason: "grok_not_configured", ambiguous: false };
  }
  let url: URL;
  try {
    url = new URL(config.grokWebhookUrl);
  } catch {
    return { ok: false, status: 0, reason: "bad_url", ambiguous: false };
  }
  const https = url.protocol === "https:";
  const insecureOk = config.allowInsecureWebhook && url.protocol === "http:";
  if (!https && !insecureOk) return { ok: false, status: 0, reason: "insecure_url", ambiguous: false };
  if (url.username || url.password) return { ok: false, status: 0, reason: "bad_url", ambiguous: false };

  // Exactly one attempt. Once the POST may have reached the routine, a retry could wake it twice.
  const body = encodeWakeBody(fitWakePayload(payload, config.maxWakeBodyBytes));

  try {
    const response = await fetchImpl(url.toString(), {
      method: "POST",
      redirect: "manual",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${config.grokWebhookSenderKey}`,
      },
      body,
      signal: AbortSignal.timeout(15_000),
    });
    await response.body?.cancel().catch(() => undefined);
    if (response.status >= 300 && response.status < 400) {
      return { ok: false, status: response.status, reason: "redirect", ambiguous: false };
    }
    const ok = response.status >= 200 && response.status < 300;
    return {
      ok,
      status: response.status,
      reason: ok ? "accepted" : "upstream",
      ambiguous: !ok && AMBIGUOUS_STATUSES.has(response.status),
    };
  } catch (err) {
    const ambiguous = mayHaveBeenReceived(err);
    return { ok: false, status: 0, reason: ambiguous ? "no_response" : "unreachable", ambiguous };
  }
}
