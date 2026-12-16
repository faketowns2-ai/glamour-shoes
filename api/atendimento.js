// Glamour Shoes: servidor MCP de ATENDIMENTO, para o agente de IA que conversa com o cliente no WhatsApp (Leona).
// Endereço: https://glamour-shoes.vercel.app/api/atendimento?k=CHAVE_DE_ATENDIMENTO
//
// A chave de atendimento NÃO é a chave do Admin. Ela é derivada da GS_MCP_KEY e pode ser vista pela
// ferramenta "chave_atendimento" do MCP do Admin (api/mcp.js). Quem tem esta chave só consegue:
//   ver o catálogo (sem custo), montar pedido, ver/editar/cancelar pedidos AGUARDANDO do próprio telefone
//   e gerar o link de pagamento. Não mexe em preço, estoque manual, comissão, CRM nem pedido pago.
//
// Variáveis de ambiente (as mesmas do MCP do Admin): GS_MCP_KEY, GS_ADMIN_PASS, GS_SCRIPT_URL (opcional)

const crypto = require("crypto");

const SITE = "https://glamour-shoes.vercel.app";
const SCRIPT_URL_PADRAO = "https://script.google.com/macros/s/AKfycbw1Pdwu6HC8RzYZplOuhZtYw4kbVcLJPWG35DMElEKiLg4ckebqvRcUHfZMUh_zZu3k/exec";
const VERSAO = "1.3.2";
const IP_HANDLE = "yalleybr";                 // InfiniteTag sem o $
const PIX_CHAVE = "96991219866";              // chave Pix (telefone)
const LOJA = {
  endereco: "Avenida Mendonça Furtado, 184, Centro (em frente ao Mundo das Unhas), Macapá/AP",
  horario: "segunda a sábado, das 8h às 18h"
};
const MIN_PARES_ATACADO = 1;                  // no WhatsApp da loja o atendimento é sempre com preço de atacado, sem mínimo de pares
const MAX_PEDIDOS_ABERTOS = 2;                // por telefone, para ninguém travar o estoque com reservas
const MAX_PARES_PEDIDO = 30;
const RESERVA_HORAS = 48;
const GEN = ["Feminino", "Masculino", "Infantil"];

// ─── chave ──────────────────────────────────────────────────────────────────
function chaveAtendimento() {
  const base = process.env.GS_MCP_KEY || "";
  if (base.length < 16) return "";
  return crypto.createHmac("sha256", base).update("glamour-atendimento-v1").digest("hex").slice(0, 40);
}
function chaveOk(req) {
  const esperada = chaveAtendimento();
  if (!esperada) return false;
  const u = new URL(req.url, "http://x");
  const auth = String(req.headers["authorization"] || "");
  const dada = u.searchParams.get("k") || (auth.startsWith("Bearer ") ? auth.slice(7) : "");
  const a = Buffer.from(String(dada)), b = Buffer.from(esperada);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ─── planilha (Apps Script) ─────────────────────────────────────────────────
let TOKEN = null;
const scriptUrl = () => process.env.GS_SCRIPT_URL || SCRIPT_URL_PADRAO;
async function gas(body) {
  const r = await fetch(scriptUrl(), { method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify(body), redirect: "follow" });
  const txt = await r.text();
  try { return JSON.parse(txt); } catch (e) { throw new Error("A loja não respondeu agora (HTTP " + r.status + "). Tente de novo em instantes."); }
}
async function login() {
  if (!process.env.GS_ADMIN_PASS) throw new Error("Configuração incompleta no servidor.");
  const d = await gas({ action: "login", pass: process.env.GS_ADMIN_PASS });
  if (!d.ok || !d.token) throw new Error("Não consegui acessar os pedidos agora.");
  TOKEN = d.token;
}
async function admin(body) {
  if (!TOKEN) await login();
  let d = await gas({ ...body, token: TOKEN });
  if (d && d.auth === false) { await login(); d = await gas({ ...body, token: TOKEN }); }
  if (!d || d.ok === false) throw new Error((d && d.error) || "Erro na planilha.");
  return d;
}
// Cache curto em memória (vale enquanto a função do Vercel estiver "quente"). Leituras usam o cache;
// gravações sempre leem a planilha de novo e limpam o cache, e o Apps Script confere o estoque de novo ao gravar.
const CACHE_PRODUTOS_MS = 45 * 1000, CACHE_PEDIDOS_MS = 20 * 1000;
const CACHE = { prods: null, prodsEm: 0, peds: null, pedsEm: 0, prodsP: null, pedsP: null };
function limpaCache() { CACHE.prods = CACHE.peds = null; CACHE.prodsEm = CACHE.pedsEm = 0; }
async function produtosPublicos(fresco) {      // sem custo
  if (!fresco && CACHE.prods && Date.now() - CACHE.prodsEm < CACHE_PRODUTOS_MS) return CACHE.prods;
  if (!fresco && CACHE.prodsP) return CACHE.prodsP;
  const pr = gas({ action: "load" }).then(d => { CACHE.prods = d.products || []; CACHE.prodsEm = Date.now(); return CACHE.prods; });
  CACHE.prodsP = pr; try { return await pr; } finally { CACHE.prodsP = null; }
}
async function pedidosTodos(fresco) {
  if (!fresco && CACHE.peds && Date.now() - CACHE.pedsEm < CACHE_PEDIDOS_MS) return CACHE.peds;
  if (!fresco && CACHE.pedsP) return CACHE.pedsP;
  const pr = admin({ action: "load" }).then(d => {
    CACHE.peds = d.orders || []; CACHE.pedsEm = Date.now();
    if (Array.isArray(d.products)) { CACHE.prods = d.products.map(x => { const c = Object.assign({}, x); delete c.cost; return c; }); CACHE.prodsEm = Date.now(); }
    return CACHE.peds;
  });
  CACHE.pedsP = pr; try { return await pr; } finally { CACHE.pedsP = null; }
}

// ─── utilidades ─────────────────────────────────────────────────────────────
const norm = s => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
const brl = v => "R$ " + (Number(v) || 0).toFixed(2).replace(".", ",");
const r2 = v => Math.round(v * 100) / 100;
// Telefone canônico igual ao do Apps Script: DDD + número, só dígitos, com o 9 dos celulares
function phoneKey(v) {
  let d = String(v || "").replace(/\D/g, "").replace(/^0+/, "");
  if ((d.length === 12 || d.length === 13) && d.indexOf("55") === 0) d = d.slice(2);
  if (d.length === 10 && /[6-9]/.test(d.charAt(2))) d = d.slice(0, 2) + "9" + d.slice(2);
  return d;
}
const telValido = k => k.length === 11 || k.length === 10;
const mesmoTel = (a, b) => { const x = phoneKey(a); return !!x && x === phoneKey(b); };

const oculto = p => !!(p.stock && p.stock._oculto);
const grade = p => Object.keys(p.stock || {}).filter(k => k[0] !== "_").sort((a, b) => +a - +b);
const tams = p => grade(p).filter(k => (+p.stock[k] || 0) > 0);
const pares = p => grade(p).reduce((s, k) => s + (+p.stock[k] || 0), 0);
const promo = p => { const v = +((p.stock || {})._promo) || 0, b = +p.price || 0; return v > 0 && v < b ? v : 0; };
const varejo = p => +p.varejo || +((p.stock || {})._varejo) || 0;
const atacado = p => promo(p) || (+p.price || 0);
const descPct = p => promo(p) ? Math.round((1 - promo(p) / (+p.price)) * 100) : 0;
const fotoBoa = u => String(u || "").replace(/-(480|640)-0\.webp$/, "-1024-1024.webp");

function cartao(p) {
  return {
    codigo: String(p.code), nome: String(p.name || "").replace(/\s+/g, " ").trim(), genero: p.gender,
    preco_atacado: atacado(p) || null,
    preco_atacado_sem_promocao: promo(p) ? +p.price : undefined,
    promocao: promo(p) ? `-${descPct(p)}%` : undefined,
    queima_de_estoque: promo(p) && (p.stock || {})._queima ? true : undefined,
    numeracoes_disponiveis: tams(p),
    descricao: String(p.desc || "").trim() || undefined,
    foto: fotoBoa(p.image),
    link: `${SITE}/?p=${encodeURIComponent(p.id)}`
  };
}
// "marrom" acha "MARRON", "pretu" acha "PRETO": palavra igual, contida, ou com 1 letra de diferença (palavras de 4+ letras)
function dist1(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, d = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++d > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return d + (a.length - i) + (b.length - j) <= 1;
}
function casaBusca(p, busca) {
  const alvo = norm(p.name + " " + p.code), toks = alvo.split(/\s+/);
  return norm(busca).split(/\s+/).filter(Boolean).every(w => alvo.includes(w) || (w.length >= 4 && toks.some(t => dist1(w, t))));
}
function acha(prods, ref) {
  const r = norm(ref);
  if (!r) return [];
  let m = prods.filter(p => norm(p.code) === r || norm(p.id) === r);
  if (!m.length) m = prods.filter(p => norm(p.name).replace(/\s+/g, " ") === r);
  if (!m.length) m = prods.filter(p => norm(p.name).replace(/\s+/g, " ").includes(r));
  if (!m.length) m = prods.filter(p => casaBusca(p, ref));
  return m;
}
function etapa(o) {
  if (o.status === "cancelled") return (o.pagamento || {})._expirado ? "cancelado (prazo de 48h venceu)" : "cancelado";
  const e = (o.pagamento || {})._etapa;
  if (e === "pronto") return "pronto para retirada/entrega";
  if (e === "finalizado") return "entregue";
  if (o.pago) return "pago";
  if (o.status === "confirmed") return "confirmado pela loja";
  return "aguardando pagamento";
}
function resumoPedido(o) {
  const pg = o.pagamento || {};
  return {
    pedido: String(o.id), data: o.dateStr || o.date, situacao: etapa(o), pago: !!o.pago,
    tipo: o.origin === "varejo" ? "varejo" : "atacado",
    itens: (o.items || []).map(i => `${i.qty}x ${String(i.name || "").trim()} nº ${i.size} (${brl(i.price)} cada)`),
    total: brl(o.total),
    reserva_ate: o.status === "pending" && !o.pago && +pg._reservaAte > 0
      ? new Date(+pg._reservaAte).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : undefined,
    entrega: o.endereco && o.endereco.rua ? `${o.endereco.rua}, ${o.endereco.numero}, ${o.endereco.bairro}, ${o.endereco.cidade}/${o.endereco.uf}` : "retirada na loja"
  };
}
const ehAberto = o => o.status === "pending" && !o.pago;
const assin = x => x.map(i => String(i.pid) + "|" + String(i.size) + "|" + (+i.qty || 1)).sort().join(",");
const GRAVADOS = new Map();   // telefone#itens -> pedido gravado nesta instância (para repetições)

// Confere o telefone, os itens e monta o carrinho no formato do site
function montaCarrinho(P, itens, modo, devolvido) {
  const erros = [], items = [], linhas = [];
  for (const it of [].concat(itens || [])) {
    const m = acha(P.filter(p => !oculto(p)), it.produto);
    if (m.length !== 1) {
      erros.push(m.length ? `"${it.produto}": mais de um produto parecido (${m.slice(0, 5).map(p => p.code + " " + p.name.trim()).join("; ")}). Use o código.` : `"${it.produto}": produto não encontrado no catálogo.`);
      continue;
    }
    const p = m[0], tam = String(it.numeracao || "").trim(), q = Math.floor(+it.quantidade || 1);
    if (!(q >= 1 && q <= 10)) { erros.push(`${p.name.trim()}: quantidade inválida.`); continue; }
    if (!grade(p).includes(tam)) { erros.push(`${p.name.trim()}: não existe a numeração ${tam}. Disponíveis: ${tams(p).join(", ") || "nenhuma"}.`); continue; }
    const usado = items.filter(x => x.pid === String(p.id) && x.size === tam).reduce((s, x) => s + x.qty, 0);
    const tem = (+p.stock[tam] || 0) + ((devolvido || {})[p.id + "|" + tam] || 0);
    if (tem < q + usado) { erros.push(`${p.name.trim()} nº ${tam}: só ${tem} em estoque.`); continue; }
    const preco = modo === "varejo" ? varejo(p) : atacado(p);
    if (!(preco > 0)) { erros.push(`${p.name.trim()}: sem preço de ${modo}.`); continue; }
    items.push({ pid: String(p.id), size: tam, qty: q });
    linhas.push({ qtd: q, produto: `${p.code} ${p.name.trim()}`, numeracao: tam, preco: preco });
  }
  const totalPares = items.reduce((s, x) => s + x.qty, 0);
  if (!erros.length && !items.length) erros.push("Nenhum item no pedido.");
  if (totalPares > MAX_PARES_PEDIDO) erros.push(`Pedido com mais de ${MAX_PARES_PEDIDO} pares: passe para um atendente humano.`);
  if (modo === "atacado" && totalPares < MIN_PARES_ATACADO) erros.push(`Preço de atacado só vale a partir de ${MIN_PARES_ATACADO} pares. Este pedido tem ${totalPares}.`);
  const total = r2(linhas.reduce((s, l) => s + l.qtd * l.preco, 0));
  return { erros, items, linhas, total, totalPares };
}
function limpaEndereco(e) {
  if (!e || typeof e !== "object") return null;
  const s = (v, n) => String(v || "").trim().slice(0, n);
  const o = { cep: String(e.cep || "").replace(/\D/g, "").slice(0, 8), rua: s(e.rua, 120), numero: s(e.numero, 20), bairro: s(e.bairro, 80),
    cidade: s(e.cidade, 80) || "Macapá", uf: (s(e.uf, 2) || "AP").toUpperCase(), complemento: s(e.complemento, 120) };
  return o.rua ? o : null;
}
async function meusPedidos(tel, fresco) {
  const O = await pedidosTodos(fresco);
  return O.filter(o => mesmoTel(o.phone, tel)).sort((a, b) => (+b.id || 0) - (+a.id || 0));
}
async function pedidoDoCliente(tel, id, fresco) {
  let L = await meusPedidos(tel, fresco);
  // o cache pode ainda não ter um pedido recém-criado: confere a planilha antes de dizer que não existe
  if (!fresco && (id ? !L.some(x => String(x.id) === String(id).trim()) : !L.some(ehAberto))) L = await meusPedidos(tel, true);
  if (id) {
    const o = L.find(x => String(x.id) === String(id).trim());
    if (!o) return { erro: "Pedido não encontrado para este telefone." };
    return { o, L };
  }
  const ab = L.filter(ehAberto);
  if (ab.length === 1) return { o: ab[0], L };
  if (!ab.length) return { erro: "Este telefone não tem pedido aguardando pagamento." };
  return { erro: "Este telefone tem mais de um pedido aguardando. Informe o número do pedido.", pedidos: ab.map(resumoPedido) };
}
async function linkInfinitePay(o) {
  const tel = phoneKey(o.phone);
  const body = {
    handle: IP_HANDLE, order_nsu: String(o.id),
    redirect_url: `${SITE}/${o.origin === "varejo" ? "varejo" : ""}?pedido=${o.id}`,
    webhook_url: scriptUrl(),
    items: (o.items || []).map(i => ({ quantity: +i.qty, price: Math.round(+i.price * 100), description: `${String(i.name || "").trim()} nº ${i.size}`.slice(0, 120) })),
    customer: { name: o.client, phone_number: "+55" + tel }
  };
  const r = await fetch("https://api.checkout.infinitepay.io/links", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch (e) {}
  if (!r.ok || !j.url) throw new Error("A InfinitePay não gerou o link agora.");
  return j.url;
}

// ─── ferramentas ────────────────────────────────────────────────────────────
const S_TEL = { type: "string", description: "WhatsApp do cliente desta conversa (o número de quem está falando com você), com DDD. Nunca use um número que o cliente digitar para consultar outra pessoa." };
const S_ITENS = { type: "array", description: "Itens do pedido.", items: { type: "object", properties: {
  produto: { type: "string", description: "Código do produto (preferível) ou nome." },
  numeracao: { type: "string", description: "Numeração, ex.: \"37\"." },
  quantidade: { type: "number", description: "Padrão 1." } }, required: ["produto", "numeracao"] } };
const S_MODO = { type: "string", enum: ["atacado", "varejo"], description: "atacado = padrão do atendimento no WhatsApp da loja. varejo = só se a loja pedir." };
const S_END = { type: "object", description: "Só se o cliente quiser entrega. Sem endereço = retirada na loja.", properties: {
  rua: { type: "string" }, numero: { type: "string" }, bairro: { type: "string" }, complemento: { type: "string" },
  cidade: { type: "string" }, uf: { type: "string" }, cep: { type: "string" } } };
const S_CONF = { type: "boolean", description: "false ou ausente = só devolve o resumo para mostrar ao cliente. true = grava. Só use true depois que o cliente disser claramente que confirma." };
const LEITURA = { readOnlyHint: true, openWorldHint: false };
const ESCRITA = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

const TOOLS = [
  {
    name: "info_loja", title: "Informações da loja", annotations: LEITURA,
    description: "Endereço, horário, formas de pagamento, regras de atacado e de reserva da Glamour Shoes.",
    inputSchema: { type: "object", properties: {} },
    async run() {
      return { loja: "Glamour Shoes", endereco_retirada: LOJA.endereco, horario: LOJA.horario, site: SITE + "/varejo",
        pagamento: { link_infinitepay: "cartão de crédito, débito ou Pix pelo link gerado na ferramenta pagamento (confirma sozinho)", infinitetag: "$" + IP_HANDLE, pix: PIX_CHAVE + " (telefone)" },
        regras: ["No WhatsApp da loja, todo pedido é com preço de atacado (com as promoções), sem quantidade mínima.",
          `O pedido segura o estoque por ${RESERVA_HORAS} horas. Sem pagamento nesse prazo, ele é cancelado e os pares voltam para a venda.`,
          "Retirada na loja no horário de funcionamento. Entrega: combinar com a loja."] };
    }
  },
  {
    name: "catalogo", title: "Catálogo", annotations: LEITURA,
    description: "Produtos à venda com estoque: código, nome, preço de atacado (com promoção, é o preço usado no atendimento), numerações disponíveis, descrição, foto e link. Filtros opcionais.",
    inputSchema: { type: "object", properties: {
      busca: { type: "string", description: "Palavras do nome, marca, cor ou código. Ex.: vans, all star preto, vans marrom. Aceita pequenas diferenças de grafia." },
      genero: { type: "string", enum: GEN }, numeracao: { type: "string", description: "Só o que tem essa numeração. Ex.: \"37\"." },
      so_promocao: { type: "boolean" }, limite: { type: "number", description: "Padrão 20." } } },
    async run(a) {
      let L = (await produtosPublicos()).filter(p => !oculto(p) && pares(p) > 0);
      if (a.busca) L = L.filter(p => casaBusca(p, a.busca));
      if (a.genero) L = L.filter(p => p.gender === a.genero);
      if (a.numeracao) L = L.filter(p => (+((p.stock || {})[String(a.numeracao)]) || 0) > 0);
      if (a.so_promocao) L = L.filter(p => promo(p));
      return { total: L.length, produtos: L.slice(0, Math.min(+a.limite || 20, 40)).map(cartao),
        lembrete: "Ao mostrar um produto ao cliente, mande SEMPRE a foto junto com a descrição na mesma mensagem." };
    }
  },
  {
    name: "ver_produto", title: "Ver produto", annotations: LEITURA,
    description: "Detalhes de um produto: preços, quantidade disponível por numeração, descrição, fotos e link.",
    inputSchema: { type: "object", properties: { produto: { type: "string", description: "Código ou nome." } }, required: ["produto"] },
    async run(a) {
      const P = (await produtosPublicos()).filter(p => !oculto(p));
      const m = acha(P, a.produto);
      if (m.length !== 1) return { erro: m.length ? "Mais de um produto parecido. Peça o código ou mostre as opções." : "Produto não encontrado.", opcoes: m.slice(0, 8).map(cartao) };
      const p = m[0], est = {};
      tams(p).forEach(k => est[k] = +p.stock[k] || 0);
      return { ...cartao(p), estoque_por_numeracao: est, fotos_extras: [...new Set((p.stock || {})._fotos || [])] };
    }
  },
  {
    name: "meus_pedidos", title: "Pedidos do cliente", annotations: LEITURA,
    description: "Pedidos do telefone desta conversa (últimos 90 dias): situação, itens, total, prazo da reserva.",
    inputSchema: { type: "object", properties: { telefone: S_TEL }, required: ["telefone"] },
    async run(a) {
      const tel = phoneKey(a.telefone);
      if (!telValido(tel)) return { erro: "Telefone inválido." };
      const lim = Date.now() - 90 * 864e5;
      const [todos, cli] = await Promise.all([meusPedidos(tel, true), gas({ action: "lookupClient", phone: tel }).catch(() => ({}))]);
      const L = todos.filter(o => !(+o.id > 1e12) || +o.id >= lim);
      const nome = cli.nome;
      return { cliente: nome || null, total: L.length, pedidos: L.slice(0, 10).map(resumoPedido) };
    }
  },
  {
    name: "criar_pedido", title: "Criar pedido", annotations: ESCRITA,
    description: "Monta o pedido e, com confirmar=true, lança no site como AGUARDANDO PAGAMENTO, reservando os pares por 48 horas. " +
      "Sem confirmar, devolve só o resumo (itens, preços, total) para você repetir ao cliente e pedir o 'confirmo'.",
    inputSchema: { type: "object", properties: {
      telefone: S_TEL, nome: { type: "string", description: "Nome do cliente." }, modo: S_MODO, itens: S_ITENS, endereco: S_END, confirmar: S_CONF },
      required: ["telefone", "nome", "itens"] },
    async run(a) {
      const tel = phoneKey(a.telefone), modo = a.modo === "varejo" ? "varejo" : "atacado";
      if (!telValido(tel)) return { erro: "Telefone inválido." };
      const nome = String(a.nome || "").trim().slice(0, 80);
      if (!nome) return { erro: "Pergunte o nome do cliente." };
      // Leitura pelo cache: na gravação o Apps Script confere o estoque de novo. Assim confirmar faz só UMA chamada à planilha.
      const P = await produtosPublicos();
      const pedido = [].concat(a.itens || []).map(it => { const m = acha(P.filter(p => !oculto(p)), it.produto); return { pid: m.length === 1 ? String(m[0].id) : "?", size: String(it.numeracao || "").trim(), qty: Math.floor(+it.quantidade || 1) }; });
      const chave = tel + "#" + assin(pedido);
      const jaGravado = o => ({ salvo: true, ja_estava_gravado: true, pedido: String(o.id), ...resumoPedido(o),
        reserva: `Os pares ficam reservados por ${RESERVA_HORAS} horas. Sem pagamento nesse prazo, o pedido é cancelado.`,
        proximo_passo: "O pedido já estava gravado. Siga normalmente: informe o número e ofereça o link de pagamento (ferramenta pagamento)." });
      // Repetição da mesma gravação (o Leona às vezes desiste de esperar e chama de novo)
      const igualRecente = L => L.find(o => ehAberto(o) && Date.now() - (+o.id || 0) < 15 * 60 * 1000 && assin((o.items || []).map(i => ({ pid: i.pid || i.productId, size: i.size, qty: i.qty }))) === assin(pedido));
      if (a.confirmar) {
        const g = GRAVADOS.get(chave);
        if (g && Date.now() - g.em < 15 * 60 * 1000) {
          const o = (await meusPedidos(tel)).find(x => String(x.id) === g.id) || (await meusPedidos(tel, true)).find(x => String(x.id) === g.id);
          if (o && ehAberto(o)) return jaGravado(o);
        }
      }
      const c = montaCarrinho(P, a.itens, modo);
      if (c.erros.length) {
        if (a.confirmar) { const o = igualRecente(await meusPedidos(tel, true)); if (o) return jaGravado(o); }
        return { erro: "Ajuste o pedido com o cliente.", detalhes: c.erros };
      }
      const end = limpaEndereco(a.endereco);
      const resumo = { cliente: nome, tipo: modo, itens: c.linhas.map(l => `${l.qtd}x ${l.produto} nº ${l.numeracao}: ${brl(l.preco)} cada`),
        pares: c.totalPares, total: brl(c.total), entrega: end ? `${end.rua}, ${end.numero}, ${end.bairro}` : "retirada na loja" };
      if (!a.confirmar) return { previa: true, mensagem: "Nada foi gravado. Repita o resumo ao cliente e só chame de novo com confirmar=true quando ele confirmar.", ...resumo };
      const abertos = (await meusPedidos(tel)).filter(ehAberto);   // cache: limite aproximado de pedidos abertos
      if (abertos.length >= MAX_PEDIDOS_ABERTOS) return { erro: `Este telefone já tem ${abertos.length} pedidos aguardando pagamento. Ofereça editar um deles (editar_pedido) ou passe para um atendente.`, pedidos: abertos.map(resumoPedido) };
      const d = await gas({ action: "createOrder", mode: modo, client: nome, phone: tel, items: c.items, endereco: end || undefined });
      limpaCache();
      if (!d || !d.ok) {
        // pode ser repetição vinda de outra instância: o pedido igual já existe e segurou o estoque
        const o = igualRecente(await meusPedidos(tel, true));
        if (o) return jaGravado(o);
        return { erro: (d && d.error) || "A loja não aceitou o pedido agora." };
      }
      GRAVADOS.set(chave, { id: String(d.id), em: Date.now() });
      return { salvo: true, pedido: String(d.id), ...resumo, total: brl(d.total),
        reserva: `Os pares ficam reservados por ${RESERVA_HORAS} horas. Sem pagamento nesse prazo, o pedido é cancelado.`,
        proximo_passo: "Ofereça o link de pagamento (ferramenta pagamento)." };
    }
  },
  {
    name: "editar_pedido", title: "Editar pedido", annotations: ESCRITA,
    description: "Troca os itens (incluir, tirar, mudar numeração ou quantidade) ou o endereço de um pedido AGUARDANDO PAGAMENTO deste telefone. " +
      "Envie a lista COMPLETA de itens como deve ficar. O pedido antigo é cancelado e um novo é criado com novo número e nova reserva de 48h. Prévia primeiro; grava com confirmar=true.",
    inputSchema: { type: "object", properties: {
      telefone: S_TEL, pedido: { type: "string", description: "Número do pedido. Pode omitir se o cliente só tiver um aguardando." },
      itens: S_ITENS, modo: S_MODO, endereco: S_END, confirmar: S_CONF }, required: ["telefone", "itens"] },
    async run(a) {
      const tel = phoneKey(a.telefone);
      if (!telValido(tel)) return { erro: "Telefone inválido." };
      const [r, P] = await Promise.all([pedidoDoCliente(tel, a.pedido, !!a.confirmar), produtosPublicos(!!a.confirmar)]);
      if (r.erro) return r;
      const o = r.o;
      if (!ehAberto(o)) return { erro: `Este pedido está "${etapa(o)}" e não pode mais ser editado por aqui. Passe para um atendente.` };
      const modo = a.modo ? (a.modo === "varejo" ? "varejo" : "atacado") : (o.origin === "varejo" ? "varejo" : "atacado");
      const dev = {};
      if ((o.pagamento || {})._estoque !== false) (o.items || []).forEach(i => { const k = (i.pid || i.productId) + "|" + i.size; dev[k] = (dev[k] || 0) + (+i.qty || 0); });
      const c = montaCarrinho(P, a.itens, modo, dev);
      if (c.erros.length) return { erro: "Ajuste o pedido com o cliente.", detalhes: c.erros };
      const end = a.endereco !== undefined ? limpaEndereco(a.endereco) : (o.endereco && o.endereco.rua ? o.endereco : null);
      const novo = { tipo: modo, itens: c.linhas.map(l => `${l.qtd}x ${l.produto} nº ${l.numeracao}: ${brl(l.preco)} cada`), pares: c.totalPares, total: brl(c.total),
        entrega: end ? `${end.rua}, ${end.numero}, ${end.bairro}` : "retirada na loja" };
      if (!a.confirmar) return { previa: true, mensagem: "Nada foi gravado. Mostre como fica e peça confirmação.", antes: resumoPedido(o), depois: novo };
      const cria = () => gas({ action: "createOrder", mode: modo, client: o.client, phone: tel, items: c.items, endereco: end || undefined });
      // 1) tenta criar o novo com o antigo ainda reservado; 2) se faltar estoque, libera o antigo e tenta de novo;
      // 3) se ainda falhar, recria o pedido antigo para o cliente não perder os pares
      limpaCache();
      let d = await cria();
      if (d && d.ok) await admin({ action: "pedidoEstoque", id: String(o.id), acao: "cancelar" });
      else {
        await admin({ action: "pedidoEstoque", id: String(o.id), acao: "cancelar" });
        d = await cria();
        if (!d || !d.ok) {
          let refeito = null;
          try {
            const old = (o.items || []).map(i => ({ pid: String(i.pid || i.productId), size: String(i.size), qty: +i.qty }));
            const x = await gas({ action: "createOrder", mode: o.origin === "varejo" ? "varejo" : "atacado", client: o.client, phone: tel, items: old, endereco: o.endereco && o.endereco.rua ? o.endereco : undefined });
            if (x && x.ok) refeito = String(x.id);
          } catch (e) {}
          return { erro: "Não consegui trocar o pedido: " + ((d && d.error) || "erro na loja") + ".",
            situacao: refeito ? `O pedido original foi refeito com o número ${refeito} (nova reserva de 48h).` : "O pedido original foi cancelado e não consegui refazer. Passe para um atendente agora." };
        }
      }
      return { salvo: true, pedido_antigo: String(o.id) + " (cancelado)", pedido: String(d.id), ...novo, total: brl(d.total),
        reserva: `Nova reserva de ${RESERVA_HORAS} horas.`, proximo_passo: "Se o cliente já tinha um link de pagamento, gere um novo (o antigo era do pedido cancelado)." };
    }
  },
  {
    // Sem destructiveHint: o Leona esconde do agente as ferramentas marcadas como destrutivas.
    // Cancelar só vale para pedido aguardando pagamento e devolve os pares ao estoque.
    name: "cancelar_pedido", title: "Cancelar pedido", annotations: ESCRITA,
    description: "Cancela um pedido AGUARDANDO PAGAMENTO deste telefone e devolve os pares ao estoque. Pedido pago não é cancelado por aqui. Prévia primeiro; grava com confirmar=true.",
    inputSchema: { type: "object", properties: { telefone: S_TEL, pedido: { type: "string" }, confirmar: S_CONF }, required: ["telefone"] },
    async run(a) {
      const tel = phoneKey(a.telefone);
      if (!telValido(tel)) return { erro: "Telefone inválido." };
      // cache: o Apps Script recusa cancelar pedido pago, então não precisa reler a planilha antes
      const r = await pedidoDoCliente(tel, a.pedido);
      if (r.erro) return r;
      const o = r.o;
      if (o.status === "cancelled") return a.confirmar ? { salvo: true, ja_estava_cancelado: true, cancelado: resumoPedido(o) } : { erro: "Este pedido já está cancelado.", pedido: resumoPedido(o) };
      if (!ehAberto(o)) return { erro: `Este pedido está "${etapa(o)}". Cancelamento ou troca de pedido pago é com um atendente.` };
      if (!a.confirmar) return { previa: true, mensagem: "Nada foi cancelado. Confirme com o cliente.", pedido: resumoPedido(o) };
      const x = await admin({ action: "pedidoEstoque", id: String(o.id), acao: "cancelar" }).catch(e => ({ ok: false, error: e.message }));
      limpaCache();
      if (x && x.ok === false) return { erro: "A loja não cancelou: " + (x.error || "erro") + ". Passe para um atendente." };
      return { salvo: true, cancelado: resumoPedido({ ...o, status: "cancelled" }) };
    }
  },
  {
    name: "pagamento", title: "Link de pagamento", annotations: ESCRITA,
    description: "Gera o link de pagamento da InfinitePay (cartão de crédito em até 12x, débito ou Pix) para um pedido AGUARDANDO PAGAMENTO deste telefone. " +
      "Quando o cliente paga pelo link, o pedido é confirmado sozinho no site. Também devolve a InfiniteTag e a chave Pix como alternativas.",
    inputSchema: { type: "object", properties: { telefone: S_TEL, pedido: { type: "string" } }, required: ["telefone"] },
    async run(a) {
      const tel = phoneKey(a.telefone);
      if (!telValido(tel)) return { erro: "Telefone inválido." };
      const r = await pedidoDoCliente(tel, a.pedido);
      if (r.erro) return r;
      const o = r.o;
      if (o.pago) return { erro: "Este pedido já está pago.", pedido: resumoPedido(o) };
      if (!ehAberto(o)) return { erro: `Este pedido está "${etapa(o)}". Não dá para pagar por aqui; passe para um atendente.` };
      const url = await linkInfinitePay(o);
      return { pedido: String(o.id), total: brl(o.total), link_pagamento: url,
        alternativas: { infinitetag: "$" + IP_HANDLE, pix: PIX_CHAVE + " (telefone)",
          aviso: "Pagando pelo link, a confirmação é automática. Por InfiniteTag ou Pix, o cliente manda o comprovante e um atendente confere." },
        reserva_ate: resumoPedido(o).reserva_ate };
    }
  }
];

// ─── protocolo MCP (HTTP sem sessão, respostas JSON) ─────────────────────────
const INSTRUCOES = "Ferramentas de atendimento da loja Glamour Shoes (calçados, Macapá/AP), para conversar com o cliente no WhatsApp. " +
  "Use sempre o telefone da própria conversa. Antes de gravar (criar, editar, cancelar), mostre o resumo e só grave com confirmar=true depois do 'sim' do cliente. " +
  "Preço padrão é o de atacado (com promoção), sem mínimo de pares. Ao mostrar produto, mande a foto junto com a descrição.";

async function lerCorpo(req) {
  if (req.body !== undefined) return typeof req.body === "string" ? JSON.parse(req.body || "null") : req.body;
  const parts = []; for await (const c of req) parts.push(c);
  const s = Buffer.concat(parts).toString("utf8");
  return s ? JSON.parse(s) : null;
}
async function trata(msg) {
  const { id, method, params } = msg || {};
  const resp = result => ({ jsonrpc: "2.0", id, result });
  const erro = (code, message) => ({ jsonrpc: "2.0", id: id === undefined ? null : id, error: { code, message } });
  if (!msg || msg.jsonrpc !== "2.0" || typeof method !== "string") return erro(-32600, "Requisição inválida");
  if (id === undefined) return null;
  switch (method) {
    case "initialize":
      return resp({ protocolVersion: (params && params.protocolVersion) || "2025-06-18", capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "glamour-shoes-atendimento", title: "Glamour Shoes Atendimento", version: VERSAO }, instructions: INSTRUCOES });
    case "ping": return resp({});
    case "tools/list": return resp({ tools: TOOLS.map(({ run, ...t }) => t) });
    case "tools/call": {
      const t = TOOLS.find(x => x.name === (params && params.name));
      if (!t) return erro(-32602, "Ferramenta desconhecida: " + (params && params.name));
      try {
        const out = await t.run((params && params.arguments) || {});
        return resp({ content: [{ type: "text", text: JSON.stringify(out, null, 1) }], structuredContent: out, isError: !!(out && out.erro) });
      } catch (e) {
        return resp({ content: [{ type: "text", text: "Erro: " + e.message }], isError: true });
      }
    }
    case "resources/list": return resp({ resources: [] });
    case "prompts/list": return resp({ prompts: [] });
    default: return erro(-32601, "Método não suportado: " + method);
  }
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "OPTIONS") { res.statusCode = 204; return res.end(); }
  if (!chaveOk(req)) { res.statusCode = 401; res.setHeader("Content-Type", "application/json"); return res.end(JSON.stringify({ error: "Chave inválida" })); }
  if (req.method === "GET") { res.statusCode = 405; res.setHeader("Allow", "POST"); return res.end(); }
  if (req.method === "DELETE") { res.statusCode = 200; return res.end(); }
  if (req.method !== "POST") { res.statusCode = 405; return res.end(); }
  let body;
  try { body = await lerCorpo(req); } catch (e) {
    res.statusCode = 400; res.setHeader("Content-Type", "application/json");
    return res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "JSON inválido" } }));
  }
  const lote = Array.isArray(body);
  const saidas = (await Promise.all((lote ? body : [body]).map(trata))).filter(Boolean);
  if (!saidas.length) { res.statusCode = 202; return res.end(); }
  res.statusCode = 200; res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(lote ? saidas : saidas[0]));
};

module.exports.chaveAtendimento = chaveAtendimento;
