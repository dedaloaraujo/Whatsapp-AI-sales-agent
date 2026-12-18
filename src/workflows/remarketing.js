import db from '../config/database.js';
import {
    runtimeState,
    delay,
    getSaudacao,
    gerarSlug,
    aguardarConexao,
    aguardarHorarioComercial,
    enviarComDigitacao
} from '../services/messaging.js';
import { salvarMapeamentoLid } from '../services/lidResolver.js';

const DEMO_BASE_URL = (process.env.DEMO_BASE_URL || 'https://demo.seusite-exemplo.com').replace(/\/$/, '');
const DISPATCH_INTERVAL_MS = Number(process.env.DISPATCH_INTERVAL_MS ?? 900000);

export async function dispararRemarketing() {
    if (!db) {
        console.log('❌ Banco de dados offline. Impossível iniciar remarketing.');
        return;
    }

    runtimeState.loopDisparoAtivo = true;

    try {
        const leadsRemarketing = db.prepare(`
            SELECT * FROM leads
            WHERE status IN ('Isca Enviada', 'Respondeu Isca', 'Link Enviado', 'Preco Enviado')
        `).all();

        let enviados = 0;
        console.log(`\n🚀 Iniciando esteira de remarketing em 3 etapas. Contatos na fila: ${leadsRemarketing.length}`);

        for (let i = 0; i < leadsRemarketing.length; i++) {
            const sock = await aguardarConexao('remarketing');
            await aguardarHorarioComercial('Remarketing');

            const lead = leadsRemarketing[i];
            if (!lead.whatsapp || lead.whatsapp === 'não encontrado') continue;

            let numerosLimpos = lead.whatsapp.replace(/\D/g, '');
            if (!numerosLimpos.startsWith('55')) numerosLimpos = `55${numerosLimpos}`;
            const numeroJid = `${numerosLimpos}@s.whatsapp.net`;

            try {
                const [waNumero] = await sock.onWhatsApp(numeroJid);
                const jidReal = waNumero && waNumero.exists ? waNumero.jid : numeroJid;
                if (waNumero && waNumero.lid) salvarMapeamentoLid(waNumero.lid, jidReal);

                const saudacao = getSaudacao();
                runtimeState.ultimoJidContactado = jidReal;
                runtimeState.tempoUltimoContato = Date.now();
                runtimeState.disparandoAgoraPara = jidReal;

                if (lead.status === 'Isca Enviada' || lead.status === 'Respondeu Isca') {
                    console.log(`🔄 Remarketing Etapa 1/3 (Entrega de Link) para: ${lead.nome}`);
                    const linkDoSite = `${DEMO_BASE_URL}/${gerarSlug(lead.nome)}`;

                    await enviarComDigitacao(sock, jidReal, `${saudacao}!`, 5000);
                    await enviarComDigitacao(sock, jidReal, `Não quero tomar muito do seu tempo.`, 10000);
                    await enviarComDigitacao(sock, jidReal, `Antes de remover o projeto demonstrativo do servidor, queria que vocês conhecessem a página.`, 12500);
                    await enviarComDigitacao(sock, jidReal, `Segue o link para conferirem sem compromisso:\n\n${linkDoSite}`, 12000);
                    await enviarComDigitacao(sock, jidReal, `É uma estrutura enxuta, mas com design moderno, avaliações públicas, redes sociais, botão de WhatsApp e mapa interativo.`, 15000);
                    await enviarComDigitacao(sock, jidReal, `Podemos personalizar com sua logo, cores e textos ou desenvolver um projeto exclusivo do zero.`, 15000);
                    await enviarComDigitacao(sock, jidReal, `Depois me diga o que achou!`, 12000);

                    db.prepare(`UPDATE leads SET status = 'Link Enviado' WHERE id = ?`).run(lead.id);
                    enviados++;
                } else if (lead.status === 'Link Enviado') {
                    console.log(`🔄 Remarketing Etapa 2/3 (Feedback do Link) para: ${lead.nome}`);

                    await enviarComDigitacao(sock, jidReal, `${saudacao}!`, 5000);
                    await enviarComDigitacao(sock, jidReal, `Conseguiu dar uma olhada na página? Se puder, abra no computador para ver o layout completo.`, 13000);
                    await enviarComDigitacao(sock, jidReal, `Mesmo que não tenham interesse agora, o feedback de vocês ajuda muito.`, 18000);

                    db.prepare(`UPDATE leads SET status = 'Preco Enviado' WHERE id = ?`).run(lead.id);
                    enviados++;
                } else if (lead.status === 'Preco Enviado') {
                    console.log(`🔄 Remarketing Etapa 3/3 (Oferta Final) para: ${lead.nome}`);

                    await enviarComDigitacao(sock, jidReal, `${saudacao}!`, 5000);
                    await enviarComDigitacao(sock, jidReal, `Ficou alguma dúvida sobre a hospedagem ou o registro de domínio?`, 12000);
                    await enviarComDigitacao(sock, jidReal, `Por R$ 850 entregamos a página personalizada com a sua logo e os seus textos já no ar.`, 12500);
                    await enviarComDigitacao(sock, jidReal, `Também podemos criar um projeto totalmente sob medida, com a identidade da sua marca.`, 12000);

                    db.prepare(`UPDATE leads SET status = 'Remarketing Concluido' WHERE id = ?`).run(lead.id);
                    enviados++;
                }

                runtimeState.disparandoAgoraPara = null;
                await delay(DISPATCH_INTERVAL_MS);
            } catch (error) {
                runtimeState.disparandoAgoraPara = null;
                console.log(`❌ Erro no remarketing para ${lead.nome}: ${error.message}`);
            }
        }

        console.log(`\n🏁 Fim da rodada de remarketing! Total enviado: ${enviados}.`);
    } finally {
        runtimeState.disparandoAgoraPara = null;
        runtimeState.loopDisparoAtivo = false;
    }
}
