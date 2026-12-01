'use strict';

const RESULT_TYPES = new Set(['web_search_tool_result', 'web_fetch_tool_result']);

// Prepares an assistant turn to be sent back to the API on the next request.
// Normally the content is echoed unchanged. After a mid-output model fallback
// (a `fallback` block in the content), the API requires that blocks *before*
// the last fallback boundary omit thinking, client tool_use, unpaired
// server_tool_use, and other model-internal blocks; text and paired server-tool
// blocks stay, and the fallback block keeps its position.
function sanitizeAssistantContent(content) {
  if (!Array.isArray(content)) return content;
  const boundary = content.map((b) => b.type).lastIndexOf('fallback');
  if (boundary === -1) return content;

  const resultIds = new Set(
    content.filter((b) => RESULT_TYPES.has(b.type) && b.tool_use_id).map((b) => b.tool_use_id),
  );
  const useIds = new Set(content.filter((b) => b.type === 'server_tool_use').map((b) => b.id));

  return content.filter((block, i) => {
    if (i >= boundary) return true;
    switch (block.type) {
      case 'text':
      case 'fallback':
        return true;
      case 'server_tool_use':
        return resultIds.has(block.id);
      default:
        return RESULT_TYPES.has(block.type) && useIds.has(block.tool_use_id);
    }
  });
}

// Pulls the sources worth showing the user out of a finished content block:
// pages Claude actually cited, and pages it fetched and read in full.
function collectSources(block) {
  const sources = [];
  if (block.type === 'text' && Array.isArray(block.citations)) {
    for (const c of block.citations) {
      if (c && typeof c.url === 'string') sources.push({ url: c.url, title: c.title || c.url });
    }
  } else if (block.type === 'web_fetch_tool_result' && block.content?.type === 'web_fetch_result') {
    const url = block.content.url;
    if (typeof url === 'string') {
      sources.push({ url, title: block.content.content?.title || url });
    }
  }
  return sources.filter((s) => /^https?:\/\//i.test(s.url));
}

module.exports = { sanitizeAssistantContent, collectSources };
