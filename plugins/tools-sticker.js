import { sticker } from '../lib/sticker.js';
import '../config.js';

function obtenerFechaHora() {
  const ahora = new Date();
  const fecha = ahora.toLocaleDateString('es-PE', {
    timeZone: 'America/Lima',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric'
  });
  const hora = ahora.toLocaleTimeString('es-PE', {
    timeZone: 'America/Lima',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  });
  return `${fecha} ${hora}`;
}

let handler = async (m, { conn, text, usedPrefix, command }) => {
  try {
    let q = m.quoted ? m.quoted : m;
    let mime = (q.msg || q).mimetype || q.mediaType || '';

    if (!mime) {
      return m.reply(`Responde a una imagen o video corto para convertirlo en sticker*`);
    }

    if (!/image|video/g.test(mime)) {
      return m.reply(`[ ❌ ] El archivo multimedia que enviaste no es válido. Solo se permiten imágenes o videos.`);
    }

    let img = await q.download?.();
    if (!img) {
      return m.reply(`[ ❌ ] No pude descargar el archivo multimedia. Inténtalo de nuevo.`);
    }

    const packname = global.packname ?? global.info?.packname ?? '𝑹𝒆𝒎 𝑩𝒐𝒕';
    const baseAuthor = global.author ?? global.info?.author ?? 'Owner: 𝑷𝒍𝒂𝒕𝒂𝒏𝒊𝒕𝒐 ᩥ᪵⃞🍌｡•';
    const fechaHora = obtenerFechaHora();
    const author = `${baseAuthor}\n${fechaHora}`;

    let stiker = await sticker(img, false, packname, author);

    if (stiker) {
      await conn.sendMessage(m.chat, { sticker: stiker }, { quoted: m });
    } else {
      throw new Error('No se pudo generar el buffer del sticker.');
    }

  } catch (err) {
    console.error("❌ Error en el comando sticker:", err);
    await m.reply(`[ ❌ ] Hubo un error al crear el sticker, w. Intenta con otra imagen o video más corto.`);
  }
};

handler.help = ['s'];
handler.tags = ['tools'];
handler.command = ['s', 'sticker'];

export default handler;
