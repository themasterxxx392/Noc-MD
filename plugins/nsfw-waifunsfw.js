const handler = async (m, { conn, usedPrefix, command }) => {
  const base = (global.info?.evogb || 'https://api.evogb.org').replace(/\/+$/, '');
  const key = global.info?.evogbkey || 'evogb-7BKa57hD';

  await m.react?.('⏳');

  try {
    const endpoint = `${base}/nsfw/waifu?key=${encodeURIComponent(key)}&source=auto`;
    const res = await fetch(endpoint, {
      headers: { Accept: 'application/json, image/*' },
    });

    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }

    const contentType = res.headers.get('content-type') || '';
    let mediaBuffer;

    if (contentType.includes('application/json')) {
      const data = await res.json();
      const imageUrl = data?.url || data?.image || data?.data?.url || data?.result?.url;

      if (!imageUrl) {
        throw new Error('La respuesta JSON no incluye una URL de imagen');
      }

      const imgRes = await fetch(imageUrl);
      if (!imgRes.ok) {
        throw new Error(`Error al descargar imagen: HTTP ${imgRes.status}`);
      }
      mediaBuffer = Buffer.from(await imgRes.arrayBuffer());
    } else {
      mediaBuffer = Buffer.from(await res.arrayBuffer());
    }

    await conn.sendMessage(
      m.chat,
      {
        image: mediaBuffer,
        caption: `✨ *${usedPrefix}${command}*`,
      },
      { quoted: m }
    );

    await m.react?.('✅');
  } catch (err) {
    await m.react?.('❌');
    await m.reply(`No se pudo obtener la imagen (${err.message}).`);
  }
};

handler.help = ['waifunsfw'];
handler.tag = ['nsfw'];
handler.command = ['waifunsfw'];

export default handler;
