import { downloadContentFromMessage } from '@whiskeysockets/baileys';
import fs from 'fs';
import path from 'path';
import { pipeline } from 'stream/promises';

const tmpDir = path.join(process.cwd(), 'tmp');
fs.mkdirSync(tmpDir, { recursive: true });

function extraerMedia(fuente) {
  if (!fuente || typeof fuente !== 'object') return null;
  const m =
    fuente?.viewOnceMessageV2Extension?.message ||
    fuente?.viewOnceMessageV2?.message ||
    fuente?.viewOnceMessage?.message ||
    fuente?.ephemeralMessage?.message ||
    fuente;

  for (const [key, tipo, ext] of [
    ['imageMessage', 'image', 'jpg'],
    ['videoMessage', 'video', 'mp4'],
    ['ptvMessage', 'video', 'mp4'],
    ['audioMessage', 'audio', 'ogg']
  ]) {
    const data = m?.[key];
    if (data && (data.url || data.directPath)) {
      return { media: data, tipo, ext };
    }
  }
  return null;
}

async function buscarMediaEnQuoted(quoted, conn, chat) {
  const candidatos = [
    quoted?.fakeObj?.message,
    quoted?.vM?.message,
    quoted?.msg,
    quoted?.message,
    quoted?.mediaMessage,
    quoted
  ];

  for (const c of candidatos) {
    const found = extraerMedia(c);
    if (found) return found;
  }

  const id = quoted?.id || quoted?.key?.id;
  if (id && typeof conn?.loadMessage === 'function') {
    const loaded = await conn.loadMessage(chat, id).catch(() => null);
    const found = extraerMedia(loaded?.message);
    if (found) return found;
  }

  return null;
}

let handler = async (m, { conn, usedPrefix }) => {
  if (!m.quoted) return conn.reply(m.chat, '❖ Responde a un mensaje ViewOnce.', m);

  const tmpPath = path.join(tmpDir, `vo_${Date.now()}.bin`);
  let finalPath = null;

  try {
    await m.react('🕒');
    const found = await buscarMediaEnQuoted(m.quoted, conn, m.chat);
    if (!found) {
      await m.react('✖️');
      return conn.reply(m.chat, '❏ El mensaje no trae datos de descarga válidos.', m);
    }

    finalPath = `${tmpPath}.${found.ext}`;
    const stream = await downloadContentFromMessage(found.media, found.tipo);
    await pipeline(stream, fs.createWriteStream(finalPath));

    const payload = found.tipo === 'video'
      ? { video: { url: finalPath }, caption: found.media.caption || '', mimetype: found.media.mimetype || 'video/mp4' }
      : found.tipo === 'image'
        ? { image: { url: finalPath }, caption: found.media.caption || '' }
        : { audio: { url: finalPath }, mimetype: found.media.mimetype || 'audio/ogg; codecs=opus', ptt: Boolean(found.media.ptt) };

    await conn.sendMessage(m.chat, payload, { quoted: m });
    await m.react('✔️');
  } catch (e) {
    await m.react('✖️');
    conn.reply(m.chat, `⚠︎ Error al ver el mensaje.\n> Usa *${usedPrefix}report* para informarlo.\n\n${e.message}`, m);
  } finally {
    for (const p of [tmpPath, finalPath].filter(Boolean)) {
      fs.promises.unlink(p).catch(() => {});
    }
  }
};

handler.command = ['ver', 'viewonce', 'readvo', 'readviewonce'];
export default handler;
