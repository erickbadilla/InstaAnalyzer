import type { Database } from "bun:sqlite";

import type { ChatConversation, ChatMessage, ChatToolCall } from "@instaanalyzer/domain";
import type { ChatRepository } from "@instaanalyzer/application";

interface ChatConversationRow {
  id: string;
  provider_id: string | null;
  account_id: string | null;
  title: string;
  created_at: string;
  updated_at: string;
}

interface ChatMessageRow {
  id: string;
  conversation_id: string;
  role: string;
  content: string;
  tool_calls: string | null;
  tool_call_id: string | null;
  created_at: string;
}

function mapConversation(row: ChatConversationRow): ChatConversation {
  return {
    id: row.id,
    providerId: row.provider_id,
    accountId: row.account_id,
    title: row.title,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Parses a persisted `tool_calls` JSON column. Malformed JSON degrades to
 * `null` (never fabricated) — the same discipline as the DM media columns.
 */
function parseToolCalls(raw: string | null): readonly ChatToolCall[] | null {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed as readonly ChatToolCall[];
  } catch {
    return null;
  }
}

function mapMessage(row: ChatMessageRow): ChatMessage {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    role: row.role as ChatMessage["role"],
    content: row.content,
    toolCalls: parseToolCalls(row.tool_calls),
    toolCallId: row.tool_call_id,
    createdAt: row.created_at,
  };
}

export class SqliteChatRepository implements ChatRepository {
  constructor(private readonly db: Database) {}

  async createConversation(conversation: ChatConversation): Promise<ChatConversation> {
    this.db
      .query(
        `INSERT INTO chat_conversations
           (id, provider_id, account_id, title, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        conversation.id,
        conversation.providerId,
        conversation.accountId,
        conversation.title,
        conversation.createdAt,
        conversation.updatedAt,
      );
    return conversation;
  }

  async getConversation(id: string): Promise<ChatConversation | null> {
    const row = this.db.query("SELECT * FROM chat_conversations WHERE id = ?").get(id) as
      | ChatConversationRow
      | undefined;
    return row ? mapConversation(row) : null;
  }

  async listConversations(limit?: number): Promise<ChatConversation[]> {
    // Most recently updated first (the conversation list order).
    const rows =
      limit === undefined
        ? (this.db
            .query("SELECT * FROM chat_conversations ORDER BY updated_at DESC, rowid DESC")
            .all() as unknown as ChatConversationRow[])
        : (this.db
            .query(
              "SELECT * FROM chat_conversations ORDER BY updated_at DESC, rowid DESC LIMIT ?",
            )
            .all(limit) as unknown as ChatConversationRow[]);
    return rows.map(mapConversation);
  }

  async updateConversation(conversation: ChatConversation): Promise<ChatConversation> {
    this.db
      .query(
        `UPDATE chat_conversations
           SET provider_id = ?, account_id = ?, title = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        conversation.providerId,
        conversation.accountId,
        conversation.title,
        conversation.updatedAt,
        conversation.id,
      );
    return conversation;
  }

  async deleteConversation(id: string): Promise<void> {
    // Messages cascade (FK ON DELETE CASCADE).
    this.db.query("DELETE FROM chat_conversations WHERE id = ?").run(id);
  }

  async clearHistory(): Promise<void> {
    // The clear-history control removes ALL conversations and messages.
    this.db.exec("DELETE FROM chat_messages; DELETE FROM chat_conversations;");
  }

  async addMessage(message: ChatMessage): Promise<ChatMessage> {
    this.db
      .query(
        `INSERT INTO chat_messages
           (id, conversation_id, role, content, tool_calls, tool_call_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        message.id,
        message.conversationId,
        message.role,
        message.content,
        message.toolCalls === null ? null : JSON.stringify(message.toolCalls),
        message.toolCallId,
        message.createdAt,
      );
    return message;
  }

  async listMessages(conversationId: string): Promise<ChatMessage[]> {
    // Oldest first (the replay order). `rowid` breaks ties within one
    // millisecond — messages appended in the same tick keep insertion order.
    const rows = this.db
      .query(
        "SELECT * FROM chat_messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC",
      )
      .all(conversationId) as unknown as ChatMessageRow[];
    return rows.map(mapMessage);
  }
}
