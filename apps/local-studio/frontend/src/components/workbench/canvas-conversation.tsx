import { useState } from "react";
import { Maximize2, Pencil, SquarePen } from "lucide-react";
import { useNav } from "@inneranimalmedia/agentsam-nav";
import { AgentConversationSurface } from "@inneranimalmedia/agentsam-workbench/agent";
import { IconAction } from "@/components/ui/icon-action";
import { Composer } from "@/components/workbench/composer";
import { MessageList } from "@/components/workbench/thread";
import { useWorkStore } from "@/lib/work/store";

export function CanvasConversation({ onClose }: { onClose: () => void }) {
  const { data } = useNav();
  const chat = useWorkStore(state => state.chats.find(item => item.id === state.activeChatId));
  const streaming = useWorkStore(state => !!chat && state.streamingIds.includes(chat.id));
  const [renameId, setRenameId] = useState<string>();
  const workMode = data.mode === "work";
  const empty = !chat?.messages.some(message => message.role === "user" && message.id !== "welcome-msg");

  return <>
    <header className="studio-canvas-chat-header">
      {chat && renameId === chat.id ? <form onSubmit={event => {
        event.preventDefault();
        const title = String(new FormData(event.currentTarget).get("title") || "").trim();
        if (title) useWorkStore.getState().renameChat(chat.id, title);
        setRenameId(undefined);
      }}>
        <input name="title" aria-label="Chat title" maxLength={160} required autoFocus
          defaultValue={chat.title} onFocus={event => event.currentTarget.select()}
          onKeyDown={event => { if (event.key === "Escape") setRenameId(undefined); }} />
        <button type="submit">Save</button>
      </form> : <button type="button" className="studio-canvas-chat-title" title={chat ? "Rename chat" : undefined}
        disabled={!chat} onClick={() => setRenameId(chat?.id)}>
        <span>{chat && !empty ? chat.title : chat?.title === "New chat" ? "AgentSam" : chat?.title || "AgentSam"}</span>
        {chat && <Pencil size={14} aria-hidden="true" />}
      </button>}
      <IconAction label="New chat" variant="ghost" onClick={() => { setRenameId(undefined); useWorkStore.getState().startChat(); }}><SquarePen size={16}/></IconAction>
      <IconAction label="Return to fullscreen canvas" variant="ghost" onClick={onClose}><Maximize2 size={16}/></IconAction>
    </header>
    {chat ? <AgentConversationSurface
      empty={empty}
      thread={<MessageList messages={chat.messages} chatId={chat.id} streaming={streaming} readingMode={workMode} />}
      emptyState={<p className="studio-canvas-chat-empty">Ask AgentSam about this canvas.</p>}
      composer={<Composer workMode={workMode} showWorkShortcuts={false} targetId={chat.id} targetKind="chat" placeholder="Ask AgentSam" />}
      composerClassName="studio-canvas-chat-composer"
    /> : <p className="studio-canvas-chat-empty">Start a chat to work with AgentSam.</p>}
  </>;
}
