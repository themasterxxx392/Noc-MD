import { detenerSubBot } from '../lib/subbot.js';

const handler = async (m, { conn }) => {
  const id = String(conn.user?.id || '').split('@')[0].split(':')[0];
  if (!id || conn === globalThis.conn) return m.reply('⚠️ Este comando solo puede ser usado desde una instancia de *SubBot*.');

  await m.reply('Adiós, te voy a extrañar :(\n\n> Puedes volver a conectarte con */code* o desde el */panel*.');
  try {
    await detenerSubBot(id, { borrar: true });
    console.log(`[SubBot ${id}] Sesión cerrada y eliminada.`);
  } catch (err) {
    console.error(`❌ Error al cerrar el subbot ${id}:`, err.message);
  }
};
handler.help = ['stop'];
handler.tags = ['jadibot'];
handler.command = /^(stop)$/i;
handler.owner = true;
handler.private = true;
handler.exp = 0;

export default handler;
