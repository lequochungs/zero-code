import type { ActionHandler, ConnectorHandler } from "./types.ts";

function getTelegramToken(params: Record<string, unknown>): string {
  return (params.bot_token as string) || process.env.TELEGRAM_BOT_TOKEN || "";
}

const messageSend: ActionHandler = async (params) => {
  const token = getTelegramToken(params);
  if (!token) {
    throw new Error(
      "Telegram action requires TELEGRAM_BOT_TOKEN environment variable",
    );
  }

  const chatId = String(params.chat_id || process.env.TELEGRAM_CHAT_ID || "");
  if (!chatId) {
    throw new Error("Telegram message requires chat_id");
  }

  const text = String(params.text || "");

  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: "Markdown",
    }),
  });

  return (await res.json()) as Record<string, unknown>;
};

const messageSendApproval: ActionHandler = async (params) => {
  const token = getTelegramToken(params);
  if (!token) {
    throw new Error(
      "Telegram action requires TELEGRAM_BOT_TOKEN environment variable",
    );
  }

  const chatId = String(params.chat_id || process.env.TELEGRAM_CHAT_ID || "");
  const prompt = String(params.prompt || "Approval required");
  const gateId = String(params.gate_id || "");
  const runId = String(params.run_id || "");

  const inlineKeyboard = [
    [
      { text: "Approve", callback_data: `gate:${gateId}:approved` },
      { text: "Reject", callback_data: `gate:${gateId}:rejected` },
    ],
  ];

  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text: `*Approval Request*\n\nRun: \`${runId}\`\nPrompt: ${prompt}`,
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard: inlineKeyboard },
    }),
  });

  return (await res.json()) as Record<string, unknown>;
};

export const telegramConnector: ConnectorHandler = {
  actions: {
    "message.send": messageSend,
    "message.send_approval": messageSendApproval,
  },
};
