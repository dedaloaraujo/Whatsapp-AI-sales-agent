import db from '../config/database.js';
import {
    runtimeState,
    delay,
    getSaudacao,
    aguardarConexao,
    aguardarHorarioComercial,
    enviarComDigitacao
} from '../services/messaging.js';
import { salvarMapeamentoLid } from '../services/lidResolver.js';

const DISPATCH_INTERVAL_MS = Number(process.env.DISPATCH_INTERVAL_MS ?? 900000);

export async function dispararIscas() {
    if (!db) {
        console.log('❌ Banco de dados offline. Impossível iniciar disparos.');
        return;
    }

    runtimeState.loopDisparoAtivo = true;

    try {
        const leads = db.prepare(`SELECT * FROM leads WHERE status = 'Novo'`).all();
        let enviados = 0;

        console.log(`\n🚀 Iniciando abordagem inicial. Contatos na fila: ${leads.length}`);

        for (let i = 0; i < leads.length; i++) {
            const sock = await aguardarConexao('abordagem inicial');
            await aguardarHorarioComercial('Abordagem Inicial');

            const lead = leads[i];
            console.log(`\n🔍 [${i + 1}/${leads.length}] Processando: ${lead.nome}`);

            if (!lead.whatsapp || lead.whatsapp === 'não encontrado') {
                db.prepare(`UPDATE leads SET status = 'Numero Invalido' WHERE id = ?`).run(lead.id);
                continue;
            }

            let numerosLimpos = lead.whatsapp.replace(/\D/g, '');
            if (!numerosLimpos.startsWith('55')) numerosLimpos = `55${numerosLimpos}`;
            const numeroJid = `${numerosLimpos}@s.whatsapp.net`;

            try {
                const [waNumero] = await sock.onWhatsApp(numeroJid);

                if (!waNumero || !waNumero.exists) {
                    console.log(`⏭️ Número sem WhatsApp ativo. Pulando...`);
                    db.prepare(`UPDATE leads SET status = 'Numero Invalido' WHERE id = ?`).run(lead.id);
                    continue;
                }

                const jidReal = waNumero.jid;
                if (waNumero.lid) salvarMapeamentoLid(waNumero.lid, jidReal);

                const saudacao = getSaudacao();
                runtimeState.ultimoJidContactado = jidReal;
                runtimeState.tempoUltimoContato = Date.now();
                runtimeState.disparandoAgoraPara = jidReal;

                // Atualiza o status ANTES da 1ª mensagem para evitar race condition com auto-respostas
                db.prepare(`UPDATE leads SET status = 'Isca Enviada' WHERE id = ?`).run(lead.id);
                enviados++;

                await enviarComDigitacao(sock, jidReal, `${saudacao}!`, 5000);
                await enviarComDigitacao(
                    sock,
                    jidReal,
                    `Estava pesquisando e vi que vocês são muito bem avaliados no Google, com ${lead.nota || 'ótimas'} estrelas!`,
                    7000
                );
                await enviarComDigitacao(
                    sock,
                    jidReal,
                    `Também notei que vocês ainda não têm um site próprio para passar mais credibilidade a quem busca o serviço de vocês.`,
                    9000
                );
                await enviarComDigitacao(
                    sock,
                    jidReal,
                    `Por conta da ótima avaliação, montamos uma versão demonstrativa gratuita de um site para vocês conhecerem.`,
                    8000
                );
                await enviarComDigitacao(
                    sock,
                    jidReal,
                    `Se gostarem do resultado, o investimento é de apenas *R$ 179 em pagamento único* + *R$ 10/mês da hospedagem* + *R$ 50/ano do domínio*.`,
                    12000
                );
                await enviarComDigitacao(sock, jidReal, `Posso enviar o link para vocês darem uma olhada?`, 15000);

                console.log(`✅ Abordagem entregue. Aguardando próximo ciclo...`);
                runtimeState.disparandoAgoraPara = null;
                await delay(DISPATCH_INTERVAL_MS);
            } catch (error) {
                runtimeState.disparandoAgoraPara = null;
                console.log(`❌ Erro ao enviar para ${lead.nome}: ${error.message}`);
            }
        }

        console.log(`\n🏁 Fim da rodada de abordagem inicial! Total enviado: ${enviados}.`);
    } finally {
        runtimeState.disparandoAgoraPara = null;
        runtimeState.loopDisparoAtivo = false;
    }
}
