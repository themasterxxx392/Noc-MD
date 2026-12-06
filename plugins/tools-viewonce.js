import { downloadContentFromMessage } from '@whiskeysockets/baileys';
import fs from 'fs';
import path from 'path';
import { pipeline } from 'stream/promises';

const tmpDir = path.join(process.cwd(), 'tmp');
fs.mkdirSync(tmpDir, { recursive: true });

function buscarMedia(obj) {
  for (const fuente of [obj?.msg, obj?.message, obj?.mediaMessage, obj]) {
    const m = fuente?.viewOnceMessageV2Extension?.message || fuente?.viewOnceMessageV2?.message || fuente?.viewOnceMessage?.message || fuente;
    if (m?.imageMessage) return { media: m.imageMessage, tipo: 'image', ext: 'jpg' };
    if (m?.videoMessage) return { media: m.videoMessage, tipo: 'video', ext: 'mp4' };
    if (m?.audioMessage) return { media: m.audioMessage, tipo: 'audio', ext: 'ogg' };
  }
  return null;
}

let handler = async (m, { conn, usedPrefix }) => {
  if (!m.quoted) return conn.reply(m.chat, '❖ Responde a un mensaje ViewOnce.', m);
  const found = buscarMedia(m.quoted);
  if (!found) return conn.reply(m.chat, '❏ No se encontró contenido ViewOnce.', m);

  const tmpPath = path.join(tmpDir, `vo_${Date.now()}.${found.ext}`);
  try {
    await m.react('🕒');
    const stream = await downloadContentFromMessage(found.media, found.tipo);
    await pipeline(stream, fs.createWriteStream(tmpPath));

    const payload = found.tipo === 'video'
      ? { video: { url: tmpPath }, caption: found.media.caption || '', mimetype: found.media.mimetype || 'video/mp4' }
      : found.tipo === 'image'
        ? { image: { url: tmpPath }, caption: found.media.caption || '' }
        : { audio: { url: tmpPath }, mimetype: found.media.mimetype || 'audio/ogg; codecs=opus', ptt: Boolean(found.media.ptt) };

    await conn.sendMessage(m.chat, payload, { quoted: m });
    await m.react('✔️');
  } catch (e) {
    await m.react('✖️');
    conn.reply(m.chat, `⚠︎ Error al ver el mensaje.\n> Usa *${usedPrefix}report* para informarlo.\n\n${e.message}`, m);
  } finally {
    fs.promises.unlink(tmpPath).catch(() => {});
  }
};

handler.command = ['ver', 'viewonce'];
export default handler;
