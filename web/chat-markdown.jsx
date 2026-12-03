import React from "react";
import { MarkdownNote } from "./notes.jsx";
import { renderNote } from "./note-markdown.js";
export default function ChatMarkdown({ content }) {
  const rendered = React.useMemo(() => renderNote(content, ""), [content]);
  return (
    <div className="chat-markdown">
      <MarkdownNote rendered={rendered} />
    </div>
  );
}
