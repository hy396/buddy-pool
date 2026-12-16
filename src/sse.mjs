export function formatSSE(event, data) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function parseSSEBlock(block) {
  let event = '';
  const dataLines = [];
  const comments = [];
  for (const line of block.split('\n')) {
    if (!line) continue;
    if (line.startsWith(':')) {
      comments.push(line.slice(1).trim());
      continue;
    }
    const i = line.indexOf(':');
    const field = i < 0 ? line : line.slice(0, i);
    let value = i < 0 ? '' : line.slice(i + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') dataLines.push(value);
    else if (field === 'event') event = value;
  }
  if (dataLines.length === 0) {
    return comments.length ? { comment: comments.join(' ') } : null;
  }
  const out = { data: dataLines.join('\n') };
  if (event) out.event = event;
  return out;
}

async function readWithTimeout(reader, ms) {
  if (!ms) return reader.read();
  let timer;
  try {
    return await Promise.race([
      reader.read(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('SSE idle timeout')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Parse a text/event-stream body into {data, event} / {comment} records.
 * `idleTimeoutMs` aborts a silent upstream (Claude Code has its own idle watchdog).
 */
export async function* readSSE(body, opts = {}) {
  const decoder = new TextDecoder('utf-8');
  const reader = body.getReader();
  let buf = '';
  try {
    while (true) {
      const { done, value } = await readWithTimeout(reader, opts.idleTimeoutMs);
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      buf = buf.replace(/\r\n/g, '\n');
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const rec = parseSSEBlock(block);
        if (rec) yield rec;
      }
    }
    buf += decoder.decode();
    buf = buf.replace(/\r\n/g, '\n').trim();
    if (buf) {
      const rec = parseSSEBlock(buf);
      if (rec) yield rec;
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }
}
