let handler = async (m, { conn }) => {
  if (!m.quoted) return m.reply('Responde a un mensaje ViewOnce.');

  const q = m.quoted;
  const info = {
    quotedKeys: Object.keys(q),
    msgKeys: Object.keys(q.msg || {}),
    messageKeys: Object.keys(q.message || {}),
    mediaMessageKeys: Object.keys(q.mediaMessage || {}),
    hasDownloadFn: typeof q.download === 'function',
    hasLoadMsgFn: typeof conn?.loadMessage === 'function',
    hasStore: Boolean(conn?.store)
  };

  const str = JSON.stringify({ q, msg: q.msg, message: q.message }, (k, v) => {
    if (k === 'contextInfo' || k === 'jpegThumbnail') return '[...]';
    if (Buffer.isBuffer(v)) return `<Buffer ${v.length}>`;
    return v;
  }, 2);

  const urls = [...str.matchAll(/"(url|directPath|mediaKey|mimetype)"\s*:\s*("[^"]*"|true|false)/g)]
    .map(x => `${x[1]}: ${x[2]}`);

  let out = `❖ *Debug ViewOnce*\n\n`;
  out += `• *quoted:* ${info.quotedKeys.join(', ') || 'ninguna'}\n`;
  out += `• *msg:* ${info.msgKeys.join(', ') || 'ninguna'}\n`;
  out += `• *message:* ${info.messageKeys.join(', ') || 'ninguna'}\n`;
  out += `• *mediaMessage:* ${info.mediaMessageKeys.join(', ') || 'ninguna'}\n`;
  out += `• *q.download:* ${info.hasDownloadFn} | *loadMessage:* ${info.hasLoadMsgFn} | *store:* ${info.hasStore}\n\n`;
  out += `• *Campos clave hallados:*\n${urls.length ? urls.slice(0, 15).join('\n') : 'ninguno'}`;

  return conn.sendMessage(m.chat, { text: out }, { quoted: m });
};

handler.command = ['debugvo'];
export default handler;
