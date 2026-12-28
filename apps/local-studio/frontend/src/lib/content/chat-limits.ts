/** Shared by the client that builds chat messages and the route that validates them. */
export const MAX_CHAT_TEXT_CHARS = 12_000;
/** Extracted text of a message's attachments, appended to what the user typed. */
export const MAX_CHAT_FILE_CONTEXT_CHARS = 42_000;
export const MAX_CHAT_WIRE_CONTENT_CHARS = MAX_CHAT_TEXT_CHARS + MAX_CHAT_FILE_CONTEXT_CHARS + 2;
