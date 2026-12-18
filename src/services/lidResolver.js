import db from '../config/database.js';
import { runtimeState } from './messaging.js';

const PALAVRAS_IGNORADAS = new Set([
    'clinica', 'studio', 'estudio', 'odontologia', 'odonto', 'estetica', 'academia',
    'restaurante', 'centro', 'espaco', 'instituto', 'consultorio', 'laboratorio',
    'farmacia', 'drogaria', 'hospital', 'veterinaria', 'pet', 'solar', 'engenharia',
    'advocacia', 'contabilidade', 'psicologa', 'psicologia', 'fisioterapia', 'pilates',
    'fitness', 'loja', 'oficial', 'contato', 'atendimento', 'comercial', 'grupo',
    'servicos', 'locacoes', 'locacao', 'brasil', 'doutor', 'doutora', 'dr', 'dra'
]);

function limparTextoBusca(str) {
    return str
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9\s]/g, ' ')
        .trim();
}

export function salvarMapeamentoLid(lid, jid) {
    if (!db || !lid || !jid) return;
    db.prepare(`INSERT OR REPLACE INTO lid_map (lid, jid) VALUES (?, ?)`).run(lid, jid);
}

export function resolverLidParaJid(msg, remetente) {
    if (!remetente || !remetente.endsWith('@lid')) {
        return remetente;
    }

    let jidReal = null;

    // Camada 1: Metadados diretos do protocolo WhatsApp
    const numeroEscondido =
        msg.key.senderPn ||
        msg.key.remoteJidAlt ||
        msg.key.participantAlt ||
        msg.key.participant ||
        msg.participant;

    if (numeroEscondido && numeroEscondido.endsWith('@s.whatsapp.net')) {
        jidReal = numeroEscondido;
        salvarMapeamentoLid(remetente, jidReal);
    }

    // Camada 2: Cache persistente no SQLite
    if (!jidReal && db) {
        const row = db.prepare(`SELECT jid FROM lid_map WHERE lid = ?`).get(remetente);
        if (row) jidReal = row.jid;
    }

    // Camada 3: Heurística biométrica pelo nome do perfil (inclui leads em pós-remarketing)
    const nomePerfilWA = msg.pushName || msg.verifiedBizName || '';
    if (!jidReal && nomePerfilWA && db) {
        const pNameLimpo = limparTextoBusca(nomePerfilWA);
        const palavrasPerfil = pNameLimpo
            .split(/\s+/)
            .filter((p) => p.length >= 3 && !PALAVRAS_IGNORADAS.has(p));

        const leadsAtivos = db.prepare(`
            SELECT id, nome, whatsapp
            FROM leads
            WHERE status IN ('Isca Enviada', 'Respondeu Isca', 'Link Enviado', 'Preco Enviado', 'Remarketing Concluido')
            ORDER BY id DESC
        `).all();

        let melhorLead = null;
        let maiorPontuacao = 0;

        for (const leadAtivo of leadsAtivos) {
            const nomeDBLimpo = limparTextoBusca(leadAtivo.nome);
            const palavrasDB = nomeDBLimpo
                .split(/\s+/)
                .filter((p) => p.length >= 3 && !PALAVRAS_IGNORADAS.has(p));

            if (
                pNameLimpo.length > 3 &&
                (nomeDBLimpo === pNameLimpo || nomeDBLimpo.includes(pNameLimpo) || pNameLimpo.includes(nomeDBLimpo))
            ) {
                melhorLead = leadAtivo;
                maiorPontuacao = 100;
                break;
            }

            let pontos = 0;
            for (const palavra of palavrasPerfil) {
                if (palavrasDB.includes(palavra)) pontos++;
            }

            if (pontos > maiorPontuacao) {
                maiorPontuacao = pontos;
                melhorLead = leadAtivo;
            }
        }

        if (melhorLead && maiorPontuacao > 0 && melhorLead.whatsapp) {
            let numLimpo = melhorLead.whatsapp.replace(/\D/g, '');
            if (!numLimpo.startsWith('55')) numLimpo = `55${numLimpo}`;
            jidReal = `${numLimpo}@s.whatsapp.net`;

            salvarMapeamentoLid(remetente, jidReal);
            console.log(`🎯 Match biométrico: perfil "${nomePerfilWA}" vinculado a "${melhorLead.nome}".`);
        }
    }

    // Camada 4: Fallback temporal de 15 minutos para perfis sem nome comercial
    if (!jidReal && runtimeState.ultimoJidContactado) {
        const tempoDesdeEnvio = Date.now() - runtimeState.tempoUltimoContato;
        if (tempoDesdeEnvio < 900000) {
            jidReal = runtimeState.ultimoJidContactado;
            salvarMapeamentoLid(remetente, jidReal);
            console.log(`⏱️ Fallback de 15 min: perfil "${nomePerfilWA || 'Sem nome'}" vinculado a ${jidReal}.`);
        }
    }

    if (jidReal) {
        console.log(`🕵️‍♂️ LID resolvido para busca: ${jidReal}`);
        return jidReal;
    }

    if (!msg.key.fromMe) {
        console.log(`⚠️ LID desconhecido (${remetente} | Perfil: "${nomePerfilWA}").`);
    }
    return remetente;
}
