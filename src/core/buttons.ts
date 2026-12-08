import { topicThreadId } from "./address.js";
import { cleanLabel, cleanText, truncateText } from "./text.js";
import {
  TELEGRAM_TEXT_LIMIT,
  type TelegramCallbackQuery,
  type TelegramInlineButton,
  type TelegramMessage,
  type TelegramUser,
} from "./types.js";

/** One question's worth of choices. Telegram allows more; a phone does not. */
export const MAX_BUTTONS = 12;
export const MAX_BUTTONS_PER_ROW = 8;
export const MAX_BUTTON_ROWS = 12;
export const MAX_BUTTON_LABEL = 64;

/**
 * Index into the keyboard we attached, not the label. callback_data is 1–64
 * bytes, and a Cyrillic label of 64 characters does not fit. The label is read
 * back from the button on the message, so a tap cannot substitute text the
 * person did not see.
 */
const CALLBACK_DATA = /^b:(0|[1-9][0-9]?)$/;

export interface InlineKeyboardMarkup {
  inline_keyboard: { text: string; callback_data: string }[][];
}

/** `undefined` means no buttons. Anything else that is not a valid list is refused. */
export function parseButtons(value: unknown): { ok: true; rows: string[][] } | { ok: false } {
  if (value === undefined) return { ok: true, rows: [] };
  if (!Array.isArray(value)) return { ok: false };
  if (value.length === 0) return { ok: true, rows: [] };

  // A flat list is one choice per row, which is what a question wants.
  // A list of lists is an explicit row layout.
  const rawRows: unknown[][] = value.every((item) => typeof item === "string")
    ? value.map((item) => [item])
    : value.every((item) => Array.isArray(item))
      ? value as unknown[][]
      : [];
  if (rawRows.length === 0 || rawRows.length > MAX_BUTTON_ROWS) return { ok: false };

  const rows: string[][] = [];
  let count = 0;
  for (const row of rawRows) {
    if (row.length === 0 || row.length > MAX_BUTTONS_PER_ROW) return { ok: false };
    const labels: string[] = [];
    for (const item of row) {
      if (typeof item !== "string") return { ok: false };
      const label = normalizeButtonLabel(item);
      if (!label) return { ok: false };
      labels.push(label);
      count += 1;
      if (count > MAX_BUTTONS) return { ok: false };
    }
    rows.push(labels);
  }
  return { ok: true, rows };
}

/** One line, 1–64 characters, with hidden controls removed. Too long is refused, not cut. */
export function normalizeButtonLabel(raw: string): string | null {
  const singleLine = raw.replace(/[\r\n\t]+/g, " ");
  const cleaned = cleanText(singleLine, singleLine.length).trim();
  if (!cleaned || cleaned.length > MAX_BUTTON_LABEL) return null;
  return cleaned;
}

export function inlineKeyboard(rows: readonly (readonly string[])[]): InlineKeyboardMarkup {
  let index = 0;
  return {
    inline_keyboard: rows.map((row) => row.map((text) => {
      const button = { text, callback_data: `b:${index}` };
      index += 1;
      return button;
    })),
  };
}

/** Question text plus the choice, capped at one Telegram message. */
export function buttonChoiceText(original: string, label: string, actor: string | null): string {
  const line = actor ? `→ ${actor}: ${label}` : `→ ${label}`;
  if (!original) return truncateText(line, TELEGRAM_TEXT_LIMIT);
  const suffix = `\n\n${line}`;
  const room = TELEGRAM_TEXT_LIMIT - suffix.length;
  if (room <= 0) return truncateText(line, TELEGRAM_TEXT_LIMIT);
  const base = original.length <= room ? original : truncateText(original, room);
  return `${base}${suffix}`;
}

export interface ButtonPress {
  callbackQueryId: string;
  label: string;
  /** Set in groups so the question shows who tapped. Private chats already know. */
  actorName: string | null;
  questionText: string;
  /** The tap as a user message. `reply_to` is the question, and `message_id` is the question's id. */
  message: TelegramMessage;
}

export type ButtonRead =
  | { ok: true; press: ButtonPress }
  | { ok: false; reason: "bad_callback" | "ignored_bot" | "unknown_button"; callbackQueryId: string | null };

export function readButtonPress(query: TelegramCallbackQuery | undefined, nowMs: number): ButtonRead {
  const callbackQueryId = callbackId(query?.id);
  if (!query || !callbackQueryId) return { ok: false, reason: "bad_callback", callbackQueryId: null };

  const message = query.message;
  const from = query.from;
  if (!message?.chat || !isSafeInt(message.chat.id) || !isSafeInt(message.message_id) || message.message_id <= 0) {
    return { ok: false, reason: "bad_callback", callbackQueryId };
  }
  if (!from || !isSafeInt(from.id)) return { ok: false, reason: "bad_callback", callbackQueryId };
  if (from.is_bot === true) return { ok: false, reason: "ignored_bot", callbackQueryId };

  const label = labelForCallback(query.data, message.reply_markup?.inline_keyboard);
  if (!label) return { ok: false, reason: "unknown_button", callbackQueryId };

  const questionText = message.text ?? message.caption ?? "";
  const actorName = message.chat.type === "private" ? null : personName(from);
  const synthetic: TelegramMessage = {
    message_id: message.message_id,
    date: Math.floor(nowMs / 1000),
    text: label,
    from,
    chat: message.chat,
    ...topicFields(message),
    reply_to_message: {
      message_id: message.message_id,
      text: questionText,
      from: message.from,
      chat: message.chat,
      ...(typeof message.date === "number" ? { date: message.date } : {}),
    },
  };
  return { ok: true, press: { callbackQueryId, label, actorName, questionText, message: synthetic } };
}

function topicFields(message: TelegramMessage): Pick<TelegramMessage, "message_thread_id" | "is_topic_message"> {
  const threadId = topicThreadId(message);
  if (threadId === null) return {};
  return { is_topic_message: true, message_thread_id: threadId };
}

function personName(user: TelegramUser): string | null {
  const first = cleanLabel(user.first_name, 64);
  if (first) return first;
  return cleanLabel(user.username, 32) || null;
}

function labelForCallback(data: unknown, rows: TelegramInlineButton[][] | undefined): string | null {
  if (typeof data !== "string" || !CALLBACK_DATA.test(data) || !Array.isArray(rows)) return null;
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    for (const button of row) {
      if (!button || typeof button !== "object" || button.callback_data !== data) continue;
      if (typeof button.text !== "string") return null;
      return normalizeButtonLabel(button.text);
    }
  }
  return null;
}

function callbackId(value: unknown): string | null {
  if (typeof value !== "string" || value.length < 1 || value.length > 200) return null;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return null;
  }
  return value;
}

function isSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}
