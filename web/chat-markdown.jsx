import React from "react";
import { MarkdownNote } from "./notes.jsx";
import { renderNote } from "./note-markdown.js";
export default function ChatMarkdown({ content, inlineDiagrams = false }) {
  const rendered = React.useMemo(
    () => renderNote(content, "", [], { inlineDiagrams }),
    [content, inlineDiagrams],
  );
  return (
    <div className="chat-markdown">
      <MarkdownNote
        rendered={rendered}
        theme={inlineDiagrams ? "island" : undefined}
      />
    </div>
  );
}
